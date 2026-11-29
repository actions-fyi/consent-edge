import { expect, test } from "vitest";
import { isCohort, join, stricterClass, stricterOwner, type Label } from "../src/index.ts";
import { withLineage, withSource } from "../src/label.ts";
import { lower } from "../src/lowering.ts";

function label(overrides: Partial<Label> = {}): Label {
  return {
    class: "personal",
    owner: "person",
    subjects: ["person:example/1"],
    categories: ["contact.email"],
    purposes: ["example/account", "example/newsletter"],
    sources: ["d1:users"],
    lineage: [],
    ...overrides,
  };
}

test("join: union of subjects, categories and sources, sorted and distinct", () => {
  const joined = join([
    label({ subjects: ["person:example/2", "person:example/1"] }),
    label({
      subjects: ["person:example/3", "person:example/1"],
      categories: ["profile.locale"],
      sources: ["http:edition", "d1:users"],
    }),
  ]);
  expect(joined.subjects).toEqual(["person:example/1", "person:example/2", "person:example/3"]);
  expect(joined.categories).toEqual(["contact.email", "profile.locale"]);
  expect(joined.sources).toEqual(["d1:users", "http:edition"]);
});

test("join: intersection of permitted purposes", () => {
  const joined = join([
    label({ purposes: ["example/account", "example/billing", "example/newsletter"] }),
    label({ purposes: ["example/billing", "example/newsletter"] }),
    label({ purposes: ["example/newsletter", "example/support"] }),
  ]);
  expect(joined.purposes).toEqual(["example/newsletter"]);
  expect(join([label(), label({ purposes: [] })]).purposes).toEqual([]);
});

test("join: the stricter class and owner", () => {
  expect(stricterClass("public", "confidential")).toBe("confidential");
  expect(stricterClass("personal", "confidential")).toBe("personal");
  expect(stricterOwner("organisation", "person")).toBe("person");
  expect(stricterOwner("public", "organisation")).toBe("organisation");
  const joined = join([
    label({ class: "public", owner: "public", subjects: [] }),
    label({ class: "confidential", owner: "organisation", subjects: ["org:example/9"] }),
  ]);
  expect(joined).toMatchObject({ class: "confidential", owner: "organisation" });
});

test("join: lineage in order of first appearance", () => {
  const joined = join([label({ lineage: ["a", "b"] }), label({ lineage: ["c", "a"] })]);
  expect(joined.lineage).toEqual(["a", "b", "c"]);
});

test("join: is commutative and idempotent for everything but lineage order", () => {
  const a = label({ subjects: ["person:example/1"], purposes: ["example/account"] });
  const b = label({ subjects: ["person:example/2"], categories: ["profile.locale"] });
  expect(join([a, b])).toEqual(join([b, a]));
  expect(join([a, a])).toEqual(a);
  expect(join([a])).toEqual(a);
});

test("join: more subjects than the threshold collapse into a cohort", () => {
  const many = Array.from({ length: 4 }, (_, i) => label({ subjects: [`person:example/${i}`] }));
  expect(join(many, 4).subjects).toHaveLength(4);
  const collapsed = join([...many, label({ subjects: ["person:example/9"] })], 4);
  expect(collapsed.subjects).toEqual({ cohort: "d1:users", size: 5 });
  // A single label over the threshold collapses too.
  const wide = label({ subjects: ["person:example/1", "person:example/2", "person:example/3"] });
  expect(join([wide], 2).subjects).toEqual({ cohort: "d1:users", size: 3 });
});

test("join: a cohort never expands again, and its size is an upper bound", () => {
  const cohort = label({ subjects: { cohort: "d1:users", size: 500 } });
  const joined = join([cohort, label({ sources: ["http:edition"] }), cohort]);
  expect(joined.subjects).toEqual({ cohort: "d1:users+http:edition", size: 1001 });
  expect(isCohort(joined.subjects)).toBe(true);
});

test("join: needs at least one label and returns frozen labels", () => {
  expect(() => join([])).toThrow(TypeError);
  expect(Object.isFrozen(join([label(), label()]))).toBe(true);
});

test("a processor's output carries its ID and, if declared, what it is", () => {
  const out = withLineage(label({ lineage: ["first"] }), "second", "newsletter.draft");
  expect(out.lineage).toEqual(["first", "second"]);
  expect(out.categories).toEqual(["contact.email", "newsletter.draft"]);
  expect(withLineage(label(), "p").categories).toEqual(["contact.email"]);
});

test("a store a value passed through is added to its sources once", () => {
  const moved = withSource(label(), "queue:newsletter-jobs");
  expect(moved.sources).toEqual(["d1:users", "queue:newsletter-jobs"]);
  expect(withSource(moved, "d1:users")).toBe(moved);
});

test("lowering: subjects become a cohort named after the processor, personal becomes confidential", () => {
  const lowered = lower(
    label({ subjects: ["person:example/1", "person:example/2"] }),
    "stats.x",
    "aggregate",
  );
  expect(lowered).toMatchObject({
    class: "confidential",
    owner: "person",
    subjects: { cohort: "stats.x", size: 2 },
    purposes: ["example/account", "example/newsletter"],
  });
  expect(lower(label({ class: "public" }), "stats.x", "aggregate").class).toBe("public");
});

test("lowering to public removes the subjects", () => {
  expect(lower(label(), "stats.x", "public")).toMatchObject({
    class: "public",
    owner: "public",
    subjects: [],
  });
});
