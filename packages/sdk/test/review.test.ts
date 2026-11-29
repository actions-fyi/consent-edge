/**
 * Regression tests for defects found in review: races between writers, state the app and core
 * must agree on, and rules about who may record what.
 */
import {
  parseEvent,
  toTimestamp,
  withEventId,
  type StoredEvent,
  type Webhook,
} from "@consentedge/schema";
import { expect, test } from "vitest";
import { createContext } from "../src/context.ts";
import { CoreResponseError, MissingCallbackError, RecordRefusedError } from "../src/index.ts";
import { applyEvents } from "../src/state/events.ts";
import {
  ACCOUNT,
  ACME,
  ALICE,
  ANALYTICS,
  APP_BASE,
  BOB,
  ERASES_NOTHING,
  generate,
  harness,
  NEWSLETTER,
  POLICY,
  SUMMARIES,
  type Harness,
} from "./support/fixtures.ts";

const DAY = 24 * 60 * 60 * 1000;

async function event(
  type: "granted" | "withdrawn",
  subject: string,
  at: number,
  origin: "app" | "core" = "app",
): Promise<StoredEvent> {
  const parsed = parseEvent({
    v: 0,
    type,
    subject,
    actor: subject,
    authority: ["consent.manage"],
    purpose: NEWSLETTER,
    revision: 1,
    occurredAt: toTimestamp(at),
    origin,
  });
  if (!parsed.ok) throw new Error("not an event");
  return withEventId(parsed.event);
}

async function refusal(action: Promise<unknown>): Promise<unknown> {
  const error = await action.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(RecordRefusedError);
  return error;
}

async function publishDocument(
  h: Harness,
  document: string,
  members: { policy: string; revision: number; tier: "editorial" | "additive" | "breaking" },
  noticeFrom: number,
): Promise<void> {
  const webhook: Webhook = {
    v: 0,
    id: `wh_${document}_${members.policy.slice(-4)}`,
    sentAt: toTimestamp(h.clock.now()),
    type: "policy.published",
    policy: members.policy as typeof POLICY,
    document,
    locale: "en",
    region: "EU",
    revision: members.revision,
    manifest: h.core.published?.hash ?? POLICY,
    effectiveAt: toTimestamp(h.clock.now()),
    tier: members.tier,
    noticeFrom: toTimestamp(noticeFrom),
  };
  const request = await h.core.signedRequest("POST", `${APP_BASE}/webhooks`, webhook);
  expect((await h.ce.handler({ basePath: "/consentedge" })(request)).status).toBe(204);
}

test("events applied at the same time give the grant of the whole set, whoever writes last", async () => {
  const h = await harness();
  await h.ce.sync();
  const now = h.clock.now();
  for (let round = 0; round < 8; round++) {
    const subject = `person:example/racer${round}`;
    // A local withdrawal, and an older consent that a sync brings from core at the same moment.
    const granted = await event("granted", subject, now - 10 * 60_000, "core");
    const withdrawn = await event("withdrawn", subject, now);
    await Promise.all([
      applyEvents(createContext(h.options), [withdrawn], { outbox: true }),
      applyEvents(createContext(h.options), [granted], { outbox: false }),
    ]);
    expect(await h.ce.events(subject)).toHaveLength(2);
    expect(await h.another().decide(subject, NEWSLETTER)).toMatchObject({
      entitled: false,
      reason: "consent_withdrawn",
    });
  }
});

test("many writers for one subject all get their events in, and the grant is the set's", async () => {
  const h = await harness();
  await h.ce.sync();
  const now = h.clock.now();
  const events = await Promise.all(
    Array.from({ length: 6 }, (_, index) =>
      event(index % 2 === 0 ? "granted" : "withdrawn", BOB, now - (6 - index) * 3_600_000),
    ),
  );
  await Promise.all(
    events.map((one) => applyEvents(createContext(h.options), [one], { outbox: false })),
  );
  expect(await h.ce.events(BOB)).toHaveLength(6);
  // The last event by time is a withdrawal.
  expect(await h.ce.decide(BOB, NEWSLETTER)).toMatchObject({ reason: "consent_withdrawn" });
});

test("a purpose the deployment has not enabled is off in the app, and cannot be consented to", async () => {
  const h = await harness();
  h.core.disabledPurposes.add(NEWSLETTER);
  h.core.disabledPurposes.add(ANALYTICS);
  await h.ce.sync();
  expect(await h.ce.decide(ALICE, ANALYTICS)).toMatchObject({
    entitled: false,
    reason: "purpose_disabled",
  });
  expect(await h.ce.decide(ALICE, NEWSLETTER)).toMatchObject({ reason: "purpose_disabled" });
  expect(await refusal(h.ce.grant({ subject: ALICE, purpose: NEWSLETTER }))).toMatchObject({
    code: "purpose_disabled",
  });
  expect(
    (await h.ce.pendingPrompts(ALICE)).filter(
      (prompt) => "purpose" in prompt && prompt.purpose === NEWSLETTER,
    ),
  ).toEqual([]);

  // The deployer switches it on in the admin dashboard: the next sync brings it.
  h.core.disabledPurposes.clear();
  await h.ce.sync();
  expect(await h.ce.entitled(ALICE, ANALYTICS)).toBe(true);
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);

  // Switched off again: the consent stays on record, the purpose is off.
  h.core.disabledPurposes.add(NEWSLETTER);
  await h.ce.sync();
  expect(await h.ce.decide(ALICE, NEWSLETTER)).toMatchObject({ reason: "purpose_disabled" });
  // Withdrawing is always possible.
  h.clock.advance(1000);
  await h.ce.withdraw({ subject: ALICE, purpose: NEWSLETTER });
});

test("a poke brings the deployment's switches at once", async () => {
  const h = await harness();
  await h.ce.sync();
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);

  // The deployer switches the purpose off; core pokes the app.
  h.core.disabledPurposes.add(NEWSLETTER);
  const poke: Webhook = {
    v: 0,
    id: "wh_switch",
    sentAt: toTimestamp(h.clock.now()),
    type: "sync.poke",
    subjects: [],
  };
  const request = await h.core.signedRequest("POST", `${APP_BASE}/webhooks`, poke);
  expect((await h.ce.handler({ basePath: "/consentedge" })(request)).status).toBe(204);
  expect(await h.ce.decide(ALICE, NEWSLETTER)).toMatchObject({
    entitled: false,
    reason: "purpose_disabled",
  });
});

test("the app computes grants with the deployment's skew window, also after it changes", async () => {
  const h = await harness();
  await h.ce.sync();
  const t0 = h.clock.now();
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER, occurredAt: t0 - DAY });
  await h.ce.withdraw({ subject: ALICE, purpose: NEWSLETTER, occurredAt: t0 });
  // Seven minutes later: outside the default window of five minutes, the consent counts.
  h.clock.advance(7 * 60_000);
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);

  // The deployment uses ten minutes. Core reads the same events as withdrawn; so does the app
  // once it has synced.
  h.core.skewWindowSeconds = 600;
  await h.ce.sync();
  expect(await h.ce.decide(ALICE, NEWSLETTER)).toMatchObject({
    entitled: false,
    reason: "consent_withdrawn",
  });
});

test("a consent within the skew window after a withdrawal is refused, with the time from which it counts", async () => {
  const h = await harness();
  await h.ce.sync();
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER, occurredAt: h.clock.now() - DAY });
  const withdrawnAt = h.clock.now();
  await h.ce.withdraw({ subject: ALICE, purpose: NEWSLETTER });
  h.clock.advance(60_000);
  expect(await refusal(h.ce.grant({ subject: ALICE, purpose: NEWSLETTER }))).toMatchObject({
    code: "withdrawn_recently",
    retryAt: toTimestamp(withdrawnAt + 5 * 60_000 + 1),
  });
  // Nothing was recorded that says otherwise.
  expect((await h.ce.events(ALICE)).map((one) => one.type)).toEqual(["granted", "withdrawn"]);

  h.clock.ms = withdrawnAt + 5 * 60_000 + 1;
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);
});

test("nobody consents for another person, and records fit the purpose's instrument", async () => {
  const h = await harness();
  await h.ce.sync();
  // An organisation's administrator cannot consent for a member (legal rule C9).
  expect(
    await refusal(
      h.ce.grant({
        subject: ALICE,
        actor: BOB,
        authority: ["consent.manage"],
        purpose: NEWSLETTER,
      }),
    ),
  ).toMatchObject({ code: "not_the_data_subject" });
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(false);
  // For an organisation, a person with the authority acts.
  await h.ce.grant({ subject: ACME, actor: BOB, purpose: SUMMARIES });

  // An objection is not undone by a later "withdrawal" or "consent" (the last event decides).
  await h.ce.object({ subject: ALICE, purpose: ANALYTICS });
  for (const record of [
    () => h.ce.withdraw({ subject: ALICE, purpose: ANALYTICS }),
    () => h.ce.grant({ subject: ALICE, purpose: ANALYTICS }),
    () => h.ce.object({ subject: ALICE, purpose: NEWSLETTER }),
    () => h.ce.object({ subject: ALICE, purpose: ACCOUNT }),
  ]) {
    expect(await refusal(record())).toMatchObject({ code: "wrong_instrument" });
  }
  expect(await h.ce.decide(ALICE, ANALYTICS)).toMatchObject({
    entitled: false,
    reason: "objected",
  });
  expect((await h.ce.events(ALICE)).map((one) => one.type)).toEqual(["objected"]);
});

test("the privacy notice is shown, never accepted", async () => {
  const h = await harness();
  await h.ce.sync();
  await publishDocument(h, "privacy_notice", { policy: POLICY, revision: 1, tier: "breaking" }, 0);
  expect(await refusal(h.ce.accept({ subject: ALICE, document: "privacy_notice" }))).toMatchObject({
    code: "not_acceptable",
  });
  expect(() => h.another({ instrumentDocuments: { contract: "privacy_notice" } })).toThrow(
    "instrumentDocuments must not name a notice document",
  );
});

test("a consent names the policy version of the notice it was given against", async () => {
  const h = await harness();
  await h.ce.sync();
  await publishDocument(h, "privacy_notice", { policy: POLICY, revision: 1, tier: "breaking" }, 0);
  const granted = await h.ce.grant({
    subject: ALICE,
    purpose: NEWSLETTER,
    context: { locale: "en", region: "EU" },
  });
  expect(granted).toMatchObject({
    policy: POLICY,
    section: h.generated.manifest.purposes[0]?.section?.hash,
  });
});

test("a notice is shown again after an additive or breaking change, not after an editorial one", async () => {
  const h = await harness();
  await h.ce.sync();
  const published = h.clock.now();
  await publishDocument(
    h,
    "privacy_notice",
    { policy: POLICY, revision: 1, tier: "breaking" },
    published,
  );
  await h.ce.noticeShown({ subject: ALICE, document: "privacy_notice" });
  const notices = async (): Promise<unknown[]> =>
    (await h.ce.pendingPrompts(ALICE)).filter((prompt) => prompt.kind === "notice");
  expect(await notices()).toEqual([]);

  // An editorial change (a typo): core keeps `noticeFrom` where it was. Nobody is prompted.
  h.clock.advance(DAY);
  const second = `sha256:${"a".repeat(64)}`;
  await publishDocument(
    h,
    "privacy_notice",
    { policy: second, revision: 1, tier: "editorial" },
    published,
  );
  expect(await notices()).toEqual([]);

  // An additive change (a new recipient on a legitimate-interest purpose): shown again.
  h.clock.advance(DAY);
  const third = `sha256:${"b".repeat(64)}`;
  await publishDocument(
    h,
    "privacy_notice",
    { policy: third, revision: 1, tier: "additive" },
    h.clock.now(),
  );
  expect(await notices()).toEqual([
    {
      kind: "notice",
      cause: "changed",
      for: ALICE,
      document: "privacy_notice",
      policy: third,
      tier: "additive",
    },
  ]);
  await h.ce.noticeShown({ subject: ALICE, document: "privacy_notice" });
  expect(await notices()).toEqual([]);
});

test("an additive change to accepted terms is announced without asking to accept again", async () => {
  const h = await harness();
  await h.ce.sync();
  const published = h.clock.now();
  await publishDocument(h, "terms", { policy: POLICY, revision: 1, tier: "breaking" }, published);
  await h.ce.accept({ subject: ALICE, document: "terms" });
  h.clock.advance(DAY);
  const next = `sha256:${"c".repeat(64)}`;
  // Missed webhook: the sync brings the version, with its tier.
  h.core.policyVersions.push({
    policy: next as typeof POLICY,
    document: "terms",
    locale: "en",
    region: "EU",
    revision: 1,
    manifest: h.core.published?.hash ?? POLICY,
    effectiveAt: toTimestamp(h.clock.now()),
    tier: "additive",
    noticeFrom: toTimestamp(h.clock.now()),
  });
  expect(await h.ce.sync()).toMatchObject({ documentsChanged: 1 });
  expect(await h.ce.entitled(ALICE, ACCOUNT)).toBe(true);
  expect(await h.ce.pendingPrompts(ALICE)).toContainEqual({
    kind: "notice",
    cause: "changed",
    for: ALICE,
    document: "terms",
    policy: next,
    tier: "additive",
  });
});

test("an erasure does not complete while a declared store has no erase callback", async () => {
  const erased: string[] = [];
  const h = await harness({
    // `d1:summaries` and `d1:profile` are declared with a subject key and have no callback.
    stores: {
      "d1:newsletter": { erase: ({ subject }) => Promise.resolve(void erased.push(subject)) },
    },
  });
  await h.ce.sync();
  const handle = h.ce.handler({ basePath: "/consentedge" });
  const deadline = toTimestamp(h.clock.now() + 30 * DAY);
  await handle(
    await h.core.signedRequest("POST", `${APP_BASE}/erase`, {
      request: "req_x",
      subject: ALICE,
      deadline,
    }),
  );
  const status = async (): Promise<unknown> =>
    (await handle(await h.core.signedRequest("GET", `${APP_BASE}/requests/req_x`))).json();
  expect(await status()).toMatchObject({ status: "pending" });
  // Nothing was erased half-way, and the app is told which stores are not covered.
  expect(erased).toEqual([]);
  const failure = h.errors.find((one) => one.error instanceof MissingCallbackError);
  expect(failure).toMatchObject({ area: "request" });
  expect(failure?.error).toMatchObject({
    callback: "erase",
    names: ["d1:summaries", "d1:profile"],
  });

  // An erasure for one purpose needs the stores that keep items for that purpose alone.
  await handle(
    await h.core.signedRequest("POST", `${APP_BASE}/erase`, {
      request: "req_y",
      subject: ALICE,
      purpose: NEWSLETTER,
      deadline,
    }),
  );
  expect(erased).toEqual([ALICE]);

  // With every store covered the first request completes.
  const fixed = h.another({
    stores: {
      "d1:newsletter": ERASES_NOTHING,
      "d1:profile": ERASES_NOTHING,
      "d1:summaries": ERASES_NOTHING,
    },
  });
  expect(await fixed.processRequests()).toMatchObject({ completed: 1 });
});

test("a derived store that is keyed by a subject is erased with the rest, or the erasure fails", async () => {
  const generated = await generate();
  generated.manifest.stores.push({
    id: "d1:digests",
    subjectKey: "user_id",
    derivedFrom: ["d1:newsletter"],
    items: { "contact.email": [NEWSLETTER] },
  });
  const h = await harness({
    generated,
    stores: {
      "d1:newsletter": ERASES_NOTHING,
      "d1:profile": ERASES_NOTHING,
      "d1:summaries": ERASES_NOTHING,
    },
  });
  await h.ce.sync();
  const handle = h.ce.handler({ basePath: "/consentedge" });
  await handle(
    await h.core.signedRequest("POST", `${APP_BASE}/erase`, {
      request: "req_d",
      subject: ALICE,
      deadline: toTimestamp(h.clock.now() + 30 * DAY),
    }),
  );
  expect(
    await (await handle(await h.core.signedRequest("GET", `${APP_BASE}/requests/req_d`))).json(),
  ).toMatchObject({ status: "pending" });
  expect(h.errors.map((one) => one.error)).toContainEqual(
    expect.objectContaining({ callback: "erase", names: ["d1:digests"] }),
  );
});

test("an answer without the protocol version is not taken for core's", async () => {
  const h = await harness();
  h.core.omitProtocolHeader = true;
  const run = await h.ce.sync();
  expect(run.ok).toBe(false);
  expect(run.error).toBeInstanceOf(CoreResponseError);
  expect(run.error).toMatchObject({ code: "unsupported_protocol_version" });
  expect((await h.ce.status()).manifest).toBeNull();
});

test("per form field: why it is collected, how long it is kept and who receives it", async () => {
  const h = await harness();
  await h.ce.sync();
  expect(
    await h.ce.fieldNotices("/api/summaries/42", { titles: "repo.commit_titles", note: "note" }),
  ).toEqual([
    {
      field: "titles",
      item: "repo.commit_titles",
      purposes: [
        {
          purpose: SUMMARIES,
          instrument: "consent",
          optional: true,
          retention: "P90D",
          recipients: ["anthropic"],
          section: {
            hash: h.generated.manifest.purposes[1]?.section?.hash,
            path: "sections/summaries.md",
            text: "We summarise your commits with an AI service.",
          },
        },
      ],
    },
    // Not declared for this route: nothing collects it.
    { field: "note", item: "note", purposes: [] },
  ]);
});
