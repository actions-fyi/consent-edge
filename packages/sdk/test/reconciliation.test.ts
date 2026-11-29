import { expect, test } from "vitest";
import { ConfigurationError, DEFAULT_RECONCILIATION_LIMIT_MS } from "../src/index.ts";
import { ALICE, ANALYTICS, BILLING, harness, NEWSLETTER, SUMMARIES } from "./support/fixtures.ts";

const HOUR = 60 * 60 * 1000;

test("past the reconciliation limit, consent-based purposes switch off and others continue", async () => {
  const h = await harness({ reconciliationLimitMs: 24 * HOUR });
  await h.ce.sync();
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  await h.ce.sync();

  // Core goes away. Within the limit nothing changes.
  h.core.reachable = false;
  h.clock.advance(23 * HOUR);
  await h.ce.scheduled();
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);
  expect((await h.ce.status()).reconciliationOverdue).toBe(false);

  // Past the limit, consent-based purposes are off …
  h.clock.advance(2 * HOUR);
  expect(await h.ce.decide(ALICE, NEWSLETTER)).toEqual({
    purpose: NEWSLETTER,
    entitled: false,
    reason: "reconciliation_overdue",
  });
  expect(await h.ce.featureEntitled(ALICE, "digest")).toBe(false);
  expect((await h.ce.status()).reconciliationOverdue).toBe(true);
  // … purposes on other instruments continue …
  expect(await h.ce.entitled(ALICE, BILLING)).toBe(true);
  expect(await h.ce.entitled(ALICE, ANALYTICS)).toBe(true);
  // … and consents can still be recorded; they take effect once the app has reconciled.
  await h.ce.grant({ subject: ALICE, purpose: SUMMARIES });
  expect(await h.ce.entitled(ALICE, SUMMARIES)).toBe(false);

  // A failed sync does not help.
  expect((await h.ce.sync()).ok).toBe(false);
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(false);

  // A completed sync does.
  h.core.reachable = true;
  expect((await h.ce.sync()).complete).toBe(true);
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);
  expect(await h.ce.entitled(ALICE, SUMMARIES)).toBe(true);
});

test("a poke's partial sync does not count as reconciliation", async () => {
  const h = await harness({ reconciliationLimitMs: 24 * HOUR });
  await h.ce.sync();
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  h.clock.advance(25 * HOUR);
  expect((await h.ce.sync({ subjects: [ALICE] })).complete).toBe(false);
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(false);
});

test("before the first sync the limit counts from the creation of the tables", async () => {
  const h = await harness({
    reconciliationLimitMs: 24 * HOUR,
    useCompiledManifestUntilSynced: true,
  });
  h.core.reachable = false;
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(true);
  h.clock.advance(25 * HOUR);
  expect(await h.ce.entitled(ALICE, NEWSLETTER)).toBe(false);
  expect(await h.ce.entitled(ALICE, BILLING)).toBe(true);
});

test("the limit defaults to seven days and can be switched off", async () => {
  expect(DEFAULT_RECONCILIATION_LIMIT_MS).toBe(7 * 24 * HOUR);
  const byDefault = await harness();
  await byDefault.ce.sync();
  await byDefault.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  byDefault.clock.advance(7 * 24 * HOUR - 1000);
  expect(await byDefault.ce.entitled(ALICE, NEWSLETTER)).toBe(true);
  byDefault.clock.advance(2000);
  expect(await byDefault.ce.entitled(ALICE, NEWSLETTER)).toBe(false);

  const unlimited = await harness({ reconciliationLimitMs: null });
  await unlimited.ce.sync();
  await unlimited.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  unlimited.clock.advance(365 * 24 * HOUR);
  expect(await unlimited.ce.entitled(ALICE, NEWSLETTER)).toBe(true);

  await expect(harness({ reconciliationLimitMs: -1 })).rejects.toBeInstanceOf(ConfigurationError);
});
