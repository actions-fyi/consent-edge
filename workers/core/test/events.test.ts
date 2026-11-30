/**
 * `POST /v1/events` (protocol §9, §11): the events that need no proof, from the app's server
 * and from the middleware, with one result per event.
 */
import { eventId, isTransientRejection } from "@consentedge/schema";
import type { EventInput, EventRejectionReason } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import {
  at,
  consent,
  consentOf,
  inForce,
  observe,
  privacyMd,
  approve,
  sendEvents,
  setUp,
  stateOf,
  withdrawal,
  type Json,
} from "./support/fixtures.ts";
import { call, callJson, clearRecords, registerApp, testStore } from "./support/harness.ts";

const APP = "app-a";
const PERSON = `person:${APP}/u1`;

beforeEach(async () => {
  await clearRecords();
  await registerApp(APP);
  await registerApp("app-b");
  await setUp();
});

const request = (more: Partial<EventInput> = {}): EventInput =>
  ({
    v: 0,
    type: "request_export",
    app: APP,
    subject: PERSON,
    actor: PERSON,
    authority: ["data.request"],
    occurredAt: at(-1000),
    origin: "app",
    request: "req_1",
    deadline: at(20 * 86_400_000),
    ...more,
  }) as EventInput;

async function reasonOf(event: EventInput, as: { as: "app-a" } | { gate: "app-a" } = { as: APP }) {
  const [result] = await sendEvents([event], as);
  return result?.status === "rejected" ? (result.reason as EventRejectionReason) : result?.status;
}

test("a batch answers one result per event, in order, and is idempotent by event ID", async () => {
  await inForce(APP);
  const events = [
    withdrawal(APP, PERSON, ["newsletter"], "app"),
    request(),
    withdrawal("app-b", "person:app-b/u1", ["newsletter"], "app"),
    withdrawal(APP, PERSON, ["newsletter"], "app", at(-400)),
  ];
  const results = await sendEvents(events, { as: APP });
  expect(results.map((result) => result.status)).toEqual([
    "stored",
    "stored",
    "rejected",
    "stored",
  ]);
  expect(results[2]?.reason).toBe("foreign_app");
  expect(results.map((result) => result.id)).toEqual(
    await Promise.all(events.map((event) => eventId(event))),
  );
  const again = await sendEvents(events, { as: APP });
  expect(again.map((result) => result.status)).toEqual([
    "duplicate",
    "duplicate",
    "rejected",
    "duplicate",
  ]);
  expect((await (await testStore()).subjectEvents(APP, PERSON)).length).toBe(3);
  // The party's consent version counts the withdrawals, not the request.
  expect((await stateOf(APP, PERSON)).consentVersion).toBe(2);
});

test("a malformed event refuses the whole batch and names the path, never the value", async () => {
  await inForce(APP);
  const good = withdrawal(APP, PERSON, ["newsletter"], "app");
  for (const bad of [
    { ...good, ip: "203.0.113.9" },
    { ...good, context: { userAgent: "Telltale/1.0" } },
    { ...good, note: "free text" },
    { ...good, occurredAt: "yesterday" },
    { ...good, subject: "person:app-a/u1@example.org" },
    { ...good, type: "granted", purpose: "app-a/newsletter", revision: 1 },
    // Subject and actor belong to the event's app.
    { ...good, app: "app-b" },
  ]) {
    const response = await callJson<Json>("/v1/events", { as: APP, body: { events: [good, bad] } });
    expect(response.status).toBe(422);
    expect(response.body["type"]).toBe("urn:consentedge:problem:invalid_event");
    expect(response.body["issues"][0].path).toMatch(/^events\.1/);
    const text = JSON.stringify(response.body);
    for (const value of ["203.0.113.9", "Telltale", "free text", "yesterday", "example.org"]) {
      expect(text).not.toContain(value);
    }
  }
  expect((await call("/v1/events", { as: APP, body: { events: [] } })).status).toBe(400);
  expect((await call("/v1/events", { as: APP, body: { events: [good], more: 1 } })).status).toBe(
    400,
  );
  expect((await call("/v1/events", { as: APP, rawBody: "{" })).status).toBe(400);
  expect((await (await testStore()).searchEvents()).entries).toEqual([]);
});

test("who may record what, and why not", async () => {
  const version = await inForce(APP);
  // A consent needs its proof: it goes to the consent endpoint, from the middleware.
  const built = await consentOf(APP, version, { subject: PERSON });
  expect(await reasonOf(built.event)).toBe("proof_required");
  expect(await reasonOf(built.event, { gate: APP })).toBe("proof_required");
  expect(isTransientRejection("proof_required")).toBe(false);

  // Each caller records under its own origin.
  expect(await reasonOf(withdrawal(APP, PERSON, ["newsletter"], "gate"))).toBe(
    "origin_not_allowed",
  );
  expect(await reasonOf(withdrawal(APP, PERSON, ["newsletter"], "app"), { gate: APP })).toBe(
    "origin_not_allowed",
  );
  expect(await reasonOf({ ...withdrawal(APP, PERSON, ["newsletter"]), origin: "core" })).toBe(
    "origin_not_allowed",
  );
  // The actor's authority must cover the act.
  expect(
    await reasonOf({
      ...withdrawal(APP, PERSON, ["newsletter"], "app"),
      authority: ["data.request"],
    } as EventInput),
  ).toBe("missing_authority");
  expect(await reasonOf(request({ authority: ["consent.manage"] } as never))).toBe(
    "missing_authority",
  );
  // The clock of the sender may be a little ahead, not an hour.
  expect(await reasonOf(withdrawal(APP, PERSON, ["newsletter"], "app", at(120_000)))).toBe(
    "stored",
  );
  expect(await reasonOf(withdrawal(APP, PERSON, ["newsletter"], "app", at(3_600_000)))).toBe(
    "in_the_future",
  );
  expect(isTransientRejection("in_the_future")).toBe(true);
  // Declarations: unknown, required, and not this party's kind to choose.
  expect(await reasonOf(withdrawal(APP, PERSON, ["ghost"], "app"))).toBe("unknown_declaration");
  expect(await reasonOf(withdrawal(APP, PERSON, ["account"], "app"))).toBe("not_optional");
  expect(
    await reasonOf({
      ...withdrawal(APP, `org:${APP}/acme`, ["newsletter"], "app"),
      actor: PERSON,
    } as EventInput),
  ).toBe("wrong_party_kind");
  // Requests: a deadline of at most a month, and an erasure of a declaration the app has.
  expect(await reasonOf(request({ deadline: at(40 * 86_400_000) } as never))).toBe(
    "deadline_too_late",
  );
  const erasure = (declaration: string) =>
    request({ type: "request_erasure", request: `req_${declaration}`, declaration } as never);
  expect(await reasonOf(erasure("ghost"))).toBe("unknown_declaration");
  expect(await reasonOf(erasure("newsletter"))).toBe("stored");
  expect(await reasonOf(request({ type: "request_completed", deadline: undefined } as never))).toBe(
    "stored",
  );
});

test("before any policy is known a withdrawal waits; a dropped declaration can still be withdrawn", async () => {
  const early = withdrawal(APP, PERSON, ["analytics"], "app");
  expect(await reasonOf(early)).toBe("unknown_declaration");
  // The reason is not final: the sender offers the event again once core knows the policy.
  expect(isTransientRejection("unknown_declaration")).toBe(true);
  const first = await inForce(APP);
  expect(await reasonOf(early)).toBe("stored");

  await consent(APP, first, { subject: "device:d", granted: ["analytics"], occurredAt: at(-9000) });
  await observe(APP, privacyMd(APP, { withoutAnalytics: true }));
  await approve(APP, 2);
  // The policy in force no longer has `analytics`; whoever allowed it can still take it back.
  expect(await reasonOf(withdrawal(APP, "device:d", ["analytics"], "gate"), { gate: APP })).toBe(
    "stored",
  );
});

test("a withdrawal from the middleware pokes the app, and one from the app pokes the middleware", async () => {
  const { controlApp, waitForReceived, received } = await import("./support/harness.ts");
  await controlApp("app-hooks", { reset: true });
  await registerApp("app-hooks", undefined, { baseUrl: "https://app-hooks.test" });
  await inForce("app-hooks");
  const fromApp = "person:app-hooks/poke-a";
  const fromGate = "device:poke";
  await sendEvents([withdrawal("app-hooks", fromApp, ["newsletter"], "app")], { as: "app-hooks" });
  await sendEvents([withdrawal("app-hooks", fromGate, ["analytics"], "gate")], {
    gate: "app-hooks",
  });
  const isPoke = (entry: { body?: Record<string, unknown> | null }): boolean =>
    entry.body?.["type"] === "sync.poke";
  // Each learns at once what the other recorded, and is not told what it recorded itself.
  const toApp = await waitForReceived(
    "app-hooks",
    (entry) => isPoke(entry) && entry.path === "/webhooks",
  );
  expect(toApp.body?.["subjects"]).toEqual([fromGate]);
  const toGate = await waitForReceived(
    "app-hooks",
    (entry) => isPoke(entry) && entry.path === "/.well-known/consentedge/poke",
  );
  expect(toGate.body?.["subjects"]).toEqual([fromApp]);
  expect(toGate.signature).toBe("ok");
  expect((await received("app-hooks")).filter(isPoke)).toHaveLength(2);
});
