import { describe, expect, test } from "vitest";
import {
  BUCKET_COUNT,
  bucketDigest,
  bucketOf,
  computeSyncState,
  diffBuckets,
  diffEvents,
  diffSubjects,
  hashString,
  rootDigest,
  subjectDigest,
  type Hash,
} from "../src/index.ts";
import { h, prng, shuffle } from "./fixtures.ts";

const EMPTY = "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" as Hash;
const PERSON = "person:example/8841";
const ORG = "org:example/inst_5512";
const DEVICE = "device:sub_3kTm";

describe("subjectDigest (§9)", () => {
  test("fixed vectors: the IDs in written form, sorted, concatenated without separator", async () => {
    expect(await subjectDigest([h("a")])).toBe(
      "sha256:9f447b1b473d359884f2b8541a1ad0b7d194ed59b79e8eee48047ec4830564fd",
    );
    expect(await subjectDigest([h("a"), h("b")])).toBe(
      "sha256:cb6e5d6424eb09d95d48672779cf707c2500440d8775f27db011b948086bb9c2",
    );
    expect(await subjectDigest([h("a"), h("b")])).toBe(await hashString(h("a") + h("b")));
  });

  test("does not depend on order, and duplicates count once", async () => {
    const expected = await subjectDigest([h("a"), h("b"), h("c")]);
    expect(await subjectDigest([h("c"), h("a"), h("b")])).toBe(expected);
    expect(await subjectDigest([h("b"), h("c"), h("b"), h("a")])).toBe(expected);
    expect(await subjectDigest(new Set([h("c"), h("b"), h("a")]))).toBe(expected);
  });

  test("changes with every event", async () => {
    expect(await subjectDigest([h("a")])).not.toBe(await subjectDigest([h("a"), h("b")]));
  });

  test("no events: the hash of the empty string", async () => {
    expect(await subjectDigest([])).toBe(EMPTY);
  });
});

describe("bucketOf (§9)", () => {
  test("fixed vectors: the first byte of the SHA-256 of the subject ID", async () => {
    expect(await bucketOf(PERSON)).toBe(177);
    expect(await bucketOf(ORG)).toBe(79);
    expect(await bucketOf(DEVICE)).toBe(249);
  });

  test("is always one of 256 buckets", async () => {
    expect(BUCKET_COUNT).toBe(256);
    const buckets = await Promise.all(
      Array.from({ length: 300 }, (_unused, index) => bucketOf(`person:example/${index}`)),
    );
    for (const bucket of buckets) {
      expect(Number.isInteger(bucket) && bucket >= 0 && bucket < 256).toBe(true);
    }
    expect(new Set(buckets).size).toBeGreaterThan(100);
  });
});

describe("bucketDigest (§9)", () => {
  const pairs = async (): Promise<{ subject: string; digest: Hash }[]> => [
    { subject: PERSON, digest: await subjectDigest([h("a"), h("b")]) },
    { subject: ORG, digest: await subjectDigest([h("a")]) },
  ];

  test("fixed vector: pairs sorted by subject, each as subject LF digest LF", async () => {
    expect(await bucketDigest(await pairs())).toBe(
      "sha256:ff3174e6a49b51a7364651de77fbb0d3e0e067054ed345d8396c0204e89609fa",
    );
    const [person, org] = await pairs();
    expect(await bucketDigest(await pairs())).toBe(
      await hashString(`${ORG}\n${org?.digest}\n${PERSON}\n${person?.digest}\n`),
    );
  });

  test("does not depend on order", async () => {
    expect(await bucketDigest((await pairs()).toReversed())).toBe(
      await bucketDigest(await pairs()),
    );
  });

  test("an empty bucket has the hash of the empty string", async () => {
    expect(await bucketDigest([])).toBe(EMPTY);
  });

  test("a subject may appear only once", async () => {
    const [person] = await pairs();
    if (!person) throw new Error("fixture");
    await expect(bucketDigest([person, person])).rejects.toThrow(TypeError);
  });
});

describe("rootDigest (§9)", () => {
  test("fixed vector: 256 empty buckets", async () => {
    const buckets = Array.from({ length: 256 }, () => EMPTY);
    expect(await rootDigest(buckets)).toBe(
      "sha256:9166145287acc1d78ecd4799d341106e83e43643f3a3e583f3c953d09c8276eb",
    );
    expect(await rootDigest(buckets)).toBe(await hashString(EMPTY.repeat(256)));
  });

  test("bucket order matters", async () => {
    const buckets = Array.from({ length: 256 }, () => EMPTY);
    const a = buckets.with(0, h("1"));
    const b = buckets.with(1, h("1"));
    expect(await rootDigest(a)).not.toBe(await rootDigest(b));
  });

  test("needs exactly 256 digests", async () => {
    await expect(rootDigest([])).rejects.toThrow(RangeError);
    await expect(rootDigest(Array.from({ length: 255 }, () => EMPTY))).rejects.toThrow(RangeError);
    await expect(rootDigest(Array.from({ length: 257 }, () => EMPTY))).rejects.toThrow(RangeError);
  });
});

describe("computeSyncState (§9)", () => {
  const events = { [PERSON]: [h("a"), h("b")], [ORG]: [h("a")], [DEVICE]: [h("c")] };

  test("fixed vector for three subjects", async () => {
    const state = await computeSyncState(events);
    expect(state.root).toBe(
      "sha256:4482674eb33958c66378b4bd2ed5be5ccc511a42434fb7508df5e744e7e8d0b1",
    );
    expect(state.buckets).toHaveLength(256);
    expect(state.subjects[177]).toEqual([
      { subject: PERSON, digest: await subjectDigest([h("a"), h("b")]) },
    ]);
    expect(state.subjects[79]?.[0]?.subject).toBe(ORG);
    expect(state.subjects[249]?.[0]?.subject).toBe(DEVICE);
    expect(state.buckets.filter((digest) => digest !== EMPTY)).toHaveLength(3);
    expect(state.root).toBe(await rootDigest(state.buckets));
  });

  test("an empty store has the root of 256 empty buckets", async () => {
    expect((await computeSyncState({})).root).toBe(
      "sha256:9166145287acc1d78ecd4799d341106e83e43643f3a3e583f3c953d09c8276eb",
    );
  });

  test("a subject without events is the same as no subject", async () => {
    const withEmpty = await computeSyncState({ ...events, "person:example/none": [] });
    expect(withEmpty.root).toBe((await computeSyncState(events)).root);
  });

  test("accepts a Map, in any order of subjects and events", async () => {
    const random = prng(3);
    const expected = (await computeSyncState(events)).root;
    for (let round = 0; round < 5; round++) {
      const shuffled = new Map(
        shuffle(Object.entries(events), random).map(([subject, ids]) => [
          subject,
          shuffle(ids, random),
        ]),
      );
      expect((await computeSyncState(shuffled)).root).toBe(expected);
    }
  });

  test("subjects that share a bucket are listed sorted, whatever the input order", async () => {
    const ids = Array.from({ length: 600 }, (_unused, index) => `person:example/${index}`);
    const input = new Map(shuffle(ids, prng(11)).map((subject) => [subject, [h("a")]]));
    const state = await computeSyncState(input);
    const shared = state.subjects.filter((bucket) => bucket.length > 1);
    expect(shared.length).toBeGreaterThan(50);
    for (const bucket of state.subjects) {
      const listed = bucket.map((pair) => pair.subject);
      expect(listed).toEqual(listed.toSorted());
    }
    expect(state.subjects.flat()).toHaveLength(600);
    const digests = await Promise.all(state.subjects.map((bucket) => bucketDigest(bucket)));
    expect(state.buckets).toEqual(digests);
    const reversed = await computeSyncState(new Map([...input].toReversed()));
    expect(reversed).toEqual(state);
  });

  test("two parties with the same events agree; one more event changes the root", async () => {
    const more = { ...events, [ORG]: [h("a"), h("d")] };
    expect((await computeSyncState(more)).root).not.toBe((await computeSyncState(events)).root);
  });
});

describe("the compare procedure (§9)", () => {
  test("equal roots: nothing to do", async () => {
    const state = await computeSyncState({ [PERSON]: [h("a")] });
    expect(diffBuckets(state, { root: state.root, buckets: state.buckets })).toEqual([]);
  });

  test("walks from roots to buckets to subjects to events", async () => {
    const local = await computeSyncState({
      [PERSON]: [h("a"), h("b")],
      [ORG]: [h("a")],
      "person:example/only-local": [h("e")],
    });
    const remote = await computeSyncState({
      [PERSON]: [h("a"), h("c")],
      [ORG]: [h("a")],
      [DEVICE]: [h("c")],
    });

    const buckets = diffBuckets(local, remote);
    const onlyLocalBucket = await bucketOf("person:example/only-local");
    expect(buckets).toEqual([177, 249, onlyLocalBucket].toSorted((a, b) => a - b));
    expect(buckets).not.toContain(79);

    const differences = buckets.flatMap((n) =>
      diffSubjects(local.subjects[n] ?? [], remote.subjects[n] ?? []),
    );
    expect(differences.map((difference) => difference.subject).toSorted()).toEqual([
      DEVICE,
      PERSON,
      "person:example/only-local",
    ]);
    expect(differences.find((d) => d.subject === DEVICE)).toMatchObject({ local: undefined });
    expect(differences.find((d) => d.subject === "person:example/only-local")).toMatchObject({
      remote: undefined,
    });

    expect(diffEvents([h("a"), h("b")], [h("a"), h("c")])).toEqual({
      missingLocally: [h("c")],
      missingRemotely: [h("b")],
    });
  });

  test("diffSubjects is sorted and leaves out equal subjects", () => {
    const local = [
      { subject: "person:example/b", digest: h("1") },
      { subject: "person:example/a", digest: h("2") },
      { subject: "person:example/c", digest: h("3") },
    ];
    const remote = [
      { subject: "person:example/c", digest: h("4") },
      { subject: "person:example/b", digest: h("1") },
    ];
    expect(diffSubjects(local, remote)).toEqual([
      { subject: "person:example/a", local: h("2"), remote: undefined },
      { subject: "person:example/c", local: h("3"), remote: h("4") },
    ]);
    expect(diffSubjects(local, local)).toEqual([]);
  });

  test("diffEvents ignores duplicates and sorts", () => {
    expect(diffEvents([h("b"), h("b")], [h("d"), h("c"), h("b")])).toEqual({
      missingLocally: [h("c"), h("d")],
      missingRemotely: [],
    });
    expect(diffEvents([], [])).toEqual({ missingLocally: [], missingRemotely: [] });
  });

  test("after exchanging the missing events both sides agree", async () => {
    const local = { [PERSON]: [h("a"), h("b")] };
    const remote = { [PERSON]: [h("a"), h("c")], [DEVICE]: [h("c")] };
    const merged: Record<string, Hash[]> = {};
    for (const subject of new Set([...Object.keys(local), ...Object.keys(remote)])) {
      const mine = (local as Record<string, Hash[]>)[subject] ?? [];
      const theirs = (remote as Record<string, Hash[]>)[subject] ?? [];
      const { missingLocally } = diffEvents(mine, theirs);
      merged[subject] = [...mine, ...missingLocally];
    }
    const mergedRemote: Record<string, Hash[]> = {};
    for (const [subject, ids] of Object.entries(merged)) {
      const theirs = (remote as Record<string, Hash[]>)[subject] ?? [];
      mergedRemote[subject] = [...theirs, ...diffEvents(ids, theirs).missingRemotely];
    }
    expect((await computeSyncState(merged)).root).toBe((await computeSyncState(mergedRemote)).root);
  });
});
