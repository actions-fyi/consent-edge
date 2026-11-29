import { expect, test } from "vitest";
import { CoreUnreachableError, MissingCallbackError } from "../src/index.ts";
import { ACCOUNT, ALICE, BILLING, harness, NEWSLETTER, SUMMARIES } from "./support/fixtures.ts";

test("nothing is published before the first sync, so every purpose is off", async () => {
  const { ce, core } = await harness();
  core.reachable = false;
  expect(await ce.decide(ALICE, BILLING)).toMatchObject({
    entitled: false,
    reason: "purpose_unknown",
  });
  expect(await ce.pendingPrompts(ALICE)).toEqual([]);
});

test("request paths never call core", async () => {
  const { ce, core } = await harness();
  await ce.sync();
  const before = core.callCount;

  await ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  await ce.entitled(ALICE, NEWSLETTER);
  await ce.decisions(ALICE);
  await ce.featureEntitled(ALICE, "digest");
  await ce.pendingPrompts(ALICE);
  await ce.guard(ALICE, { purpose: NEWSLETTER });
  await ce.withdraw({ subject: ALICE, purpose: NEWSLETTER });
  await ce.store("d1:newsletter").check({ subject: ALICE, items: ["contact.email"] });
  await ce.filterInput("/api/newsletter/subscribe", { "contact.email": "x" });
  await ce.status();
  await ce.mintDashboardToken({ actor: ALICE, authority: ["consent.manage"] });

  expect(core.callCount).toBe(before);
});

test("with core unreachable, checks and new consents work and the outbox drains later", async () => {
  const { ce, core } = await harness();
  expect((await ce.sync()).complete).toBe(true);

  core.reachable = false;
  expect(await ce.entitled(ALICE, NEWSLETTER)).toBe(false);
  expect(await ce.entitled(ALICE, BILLING)).toBe(true);

  // A new consent is effective at once.
  const granted = await ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  expect(await ce.entitled(ALICE, NEWSLETTER)).toBe(true);
  // So is a withdrawal.
  const second = await ce.grant({ subject: ALICE, purpose: SUMMARIES });
  const withdrawn = await ce.withdraw({ subject: ALICE, purpose: SUMMARIES });
  expect(await ce.entitled(ALICE, SUMMARIES)).toBe(false);

  // Prompts are served from local state and the compiled-in sections.
  const prompts = await ce.pendingPrompts(ALICE);
  expect(prompts.find((prompt) => prompt.kind === "acceptance")).toBeUndefined();
  expect(prompts).toEqual([]);

  // Delivery fails without losing anything.
  await expect(ce.flushOutbox()).rejects.toBeInstanceOf(CoreUnreachableError);
  const failed = await ce.sync();
  expect(failed).toMatchObject({ ok: false, complete: false, sent: 0 });
  expect(failed.error).toBeInstanceOf(CoreUnreachableError);
  expect((await ce.status()).outbox).toEqual({ pending: 3, retrying: 0, rejected: 0 });
  expect(core.events.size).toBe(0);
  expect(await ce.entitled(ALICE, NEWSLETTER)).toBe(true);

  // Core is back: the outbox drains.
  core.reachable = true;
  const drained = await ce.sync();
  expect(drained).toMatchObject({ ok: true, complete: true, sent: 3, rejected: 0 });
  expect((await ce.status()).outbox).toEqual({ pending: 0, retrying: 0, rejected: 0 });
  expect([...core.events.keys()].toSorted()).toEqual(
    [granted.id, second.id, withdrawn.id].toSorted(),
  );
  expect(await ce.entitled(ALICE, NEWSLETTER)).toBe(true);
  expect(await ce.entitled(ALICE, ACCOUNT)).toBe(false);
});

test("the compiled-in manifest can stand in until the first sync, for development", async () => {
  const { ce, core } = await harness({ useCompiledManifestUntilSynced: true });
  core.reachable = false;
  expect(await ce.entitled(ALICE, BILLING)).toBe(true);
  await ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  expect(await ce.entitled(ALICE, NEWSLETTER)).toBe(true);
  expect(await ce.status()).toMatchObject({ manifest: null, manifestIsCompiled: true });
});

test("the scheduled run does its local work while core is unreachable", async () => {
  const swept: string[] = [];
  const { ce, core, errors } = await harness({
    retention: { [NEWSLETTER]: ({ purpose }) => void swept.push(purpose) },
  });
  await ce.sync();
  core.reachable = false;
  const run = await ce.scheduled();
  expect(run.sync.ok).toBe(false);
  expect(run.retention.swept).toEqual([NEWSLETTER]);
  expect(swept).toEqual([NEWSLETTER]);
  // Besides the failed sync, the run says which declarations have no callback registered.
  expect(
    errors
      .filter((failure) => !(failure.error instanceof MissingCallbackError))
      .map((failure) => failure.area),
  ).toEqual(["sync"]);
  expect(
    errors.flatMap((failure) =>
      failure.error instanceof MissingCallbackError ? [failure.error.callback] : [],
    ),
  ).toEqual(["retention", "deletion", "erase"]);
});
