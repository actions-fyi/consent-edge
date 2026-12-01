import { expect, test } from "vitest";
import { asHash } from "@consentedge/schema";
import { consentTo, userConsentTo, withdraw } from "../src/index.ts";
import { flushOutbox, outboxCounts } from "../src/outbox.ts";
import { localRoot } from "../src/state/digests.ts";
import { subjectEvents } from "../src/state/events.ts";
import { sync } from "../src/sync.ts";
import { build } from "./support/consentedge.build.ts";
import { h } from "./support/core-double.ts";
import { DAY, person, world, type World } from "./support/harness.ts";

async function entitled(
  w: World,
  id: string,
  declaration: "newsletter" | "account",
): Promise<string> {
  return (await w.background(() => userConsentTo(id, declaration))).reason;
}

test("records at core arrive in the app, and both sides then hold the same set", async () => {
  const w = await world();
  const [a, b, c] = [w.user(), w.user(), w.user()];
  await w.core.consent(person(a), ["newsletter"]);
  await w.core.consent(person(b), []);
  await w.core.consent(person(c), ["newsletter"], { at: w.clock.now - DAY });
  await w.core.withdrawal(person(c), ["newsletter"]);
  // Nothing is known locally before the first sync, not even the policy.
  expect(await entitled(w, a, "newsletter")).toBe("declaration_not_offered");

  const first = await sync(w.inst);
  expect(first).toMatchObject({
    ok: true,
    complete: true,
    received: 4,
    sent: 0,
    subjects: 3,
    policyChanged: true,
  });
  expect(await entitled(w, a, "newsletter")).toBe("ok");
  expect(await entitled(w, b, "newsletter")).toBe("consent_declined");
  expect(await entitled(w, c, "newsletter")).toBe("consent_withdrawn");
  expect(await entitled(w, a, "account")).toBe("ok");
  expect((await localRoot(w.inst)).root).toBe((await w.core.syncState()).root);

  // Equal roots: the second run compares one hash and is done.
  w.core.calls.length = 0;
  const second = await sync(w.inst);
  expect(second).toMatchObject({ ok: true, complete: true, received: 0, subjects: 0 });
  expect(w.core.calls.filter((call) => call.includes("/sync/"))).toEqual(["GET /v1/sync/root"]);
  expect(w.errors).toEqual([]);
});

test("a withdrawal recorded in the app is sent to core after the response", async () => {
  const w = await world();
  const id = w.user();
  await w.core.consent(person(id), ["newsletter"]);
  await sync(w.inst);
  const { value } = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    () => withdraw(["newsletter"]),
  );
  expect(value).toMatchObject({
    type: "withdrawn",
    app: "example",
    origin: "app",
    subject: person(id),
    actor: person(id),
    authority: ["consent.manage"],
    declarations: ["newsletter"],
    context: { region: "DE", gpc: false },
  });
  expect(w.core.events.get(value.id)).toEqual(value);
  expect(await outboxCounts(w.inst)).toEqual({ pending: 0, retrying: 0, rejected: 0 });
  expect((await localRoot(w.inst)).root).toBe((await w.core.syncState()).root);
});

test("while core is unreachable nothing is lost and no request waits", async () => {
  const w = await world();
  const id = w.user();
  await w.core.consent(person(id), ["newsletter"]);
  await sync(w.inst);
  w.core.reachable = false;
  const { value } = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    async () => {
      const event = await withdraw(["newsletter"]);
      return { event, after: await userConsentTo(id, "newsletter") };
    },
  );
  // The withdrawal counts at once, from the app's own records.
  expect(value.after.reason).toBe("consent_withdrawn");
  expect(await outboxCounts(w.inst)).toMatchObject({ pending: 1 });
  const offline = await sync(w.inst);
  expect(offline).toMatchObject({ ok: false, complete: false });
  expect(offline.error).toMatchObject({ name: "CoreUnreachableError" });
  expect(w.errors.some((failure) => failure.area === "sync")).toBe(true);

  w.core.reachable = true;
  const online = await sync(w.inst);
  expect(online).toMatchObject({ ok: true, complete: true, sent: 1 });
  expect(w.core.events.has(value.event.id)).toBe(true);
});

test("a refusal that may pass is offered again; a final one leaves the synced set", async () => {
  const w = await world();
  const id = w.user();
  await w.core.consent(person(id), ["newsletter"]);
  await sync(w.inst);
  w.core.unknownDeclarations.add("newsletter");
  const { value: event } = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    () => withdraw(["newsletter"]),
  );
  expect(await outboxCounts(w.inst)).toEqual({ pending: 1, retrying: 1, rejected: 0 });
  expect(w.errors.map((failure) => failure.error)).toMatchObject([
    { name: "EventRefusedError", reason: "unknown_declaration", retried: true },
  ]);
  // Not yet due: nothing is sent.
  expect(await flushOutbox(w.inst)).toEqual({ sent: 0, rejected: 0 });
  // Both sides agree meanwhile, because the event is not part of the app's digest.
  expect((await sync(w.inst)).complete).toBe(true);

  w.core.unknownDeclarations.clear();
  w.clock.now += 61_000;
  expect(await flushOutbox(w.inst)).toEqual({ sent: 1, rejected: 0 });
  expect(w.core.events.has(event.id)).toBe(true);
  expect((await localRoot(w.inst)).root).toBe((await w.core.syncState()).root);

  // A transient refusal never becomes final by itself (protocol §11, "Waiting records").
  const other = w.user();
  await w.core.consent(person(other), ["newsletter"]);
  await sync(w.inst);
  w.core.unknownDeclarations.add("newsletter");
  await w.call(
    { session: { user: other }, consent: await w.gate.header(w.core, person(other)) },
    () => withdraw(["newsletter"]),
  );
  // Nothing is given up on: after any time the record still waits and is offered again.
  w.clock.now += 400 * DAY;
  expect(await flushOutbox(w.inst)).toEqual({ sent: 0, rejected: 1 });
  expect(await outboxCounts(w.inst)).toEqual({ pending: 1, retrying: 1, rejected: 0 });
  // Stopping is never undone by a refusal: the app still treats it as withdrawn.
  expect(await entitled(w, other, "newsletter")).toBe("consent_withdrawn");
  w.core.unknownDeclarations.clear();
  w.clock.now += DAY;
  expect(await flushOutbox(w.inst)).toEqual({ sent: 1, rejected: 0 });
  expect(await outboxCounts(w.inst)).toEqual({ pending: 0, retrying: 0, rejected: 0 });
  expect((await sync(w.inst)).complete).toBe(true);
  expect((await localRoot(w.inst)).root).toBe((await w.core.syncState()).root);
});

test("a refusal for good is not offered again", async () => {
  // The app's build says `newsletter` is optional; the version in force at core says required.
  const w = await world({ assumeBuildInForce: true }, { inForce: false });
  await w.core.approve(build.privacy, (declarations) =>
    declarations.map((entry) =>
      entry.id === "newsletter" ? { ...entry, optional: false } : entry,
    ),
  );
  const id = w.user();
  const { value: event } = await w.call({ session: { user: id } }, () => withdraw(["newsletter"]));
  expect(w.core.events.has(event.id)).toBe(false);
  expect(await outboxCounts(w.inst)).toEqual({ pending: 0, retrying: 0, rejected: 1 });
  expect(w.errors.map((failure) => failure.error)).toMatchObject([
    { name: "EventRefusedError", reason: "not_optional", retried: false },
  ]);
  w.core.calls.length = 0;
  expect((await sync(w.inst)).complete).toBe(true);
  expect(w.core.calls).not.toContain("POST /v1/events");
  expect(await subjectEvents(w.inst, person(id))).toHaveLength(1);
});

test("a run exchanges a bounded number of subjects and the next goes on where it stopped", async () => {
  const w = await world({ maxSubjectsPerSync: 2 });
  const ids = [w.user(), w.user(), w.user(), w.user(), w.user()];
  for (const id of ids) await w.core.consent(person(id), ["newsletter"]);
  const runs = [await sync(w.inst), await sync(w.inst), await sync(w.inst)];
  expect(runs.map((run) => [run.subjects, run.complete])).toEqual([
    [2, false],
    [2, false],
    [1, true],
  ]);
  for (const id of ids) expect(await entitled(w, id, "newsletter")).toBe("ok");
});

test("an event from core is accepted only with its own ID, subject and app", async () => {
  const w = await world();
  const id = w.user();
  const event = await w.core.consent(person(id), ["newsletter"]);
  w.core.events.delete(event.id);
  w.core.events.set(h("b"), { ...event, id: asHash(h("b")) });
  const run = await sync(w.inst);
  expect(run).toMatchObject({ ok: false, received: 0 });
  expect(await subjectEvents(w.inst, person(id))).toEqual([]);
});

test("an answer without the protocol version is refused", async () => {
  const w = await world();
  await w.core.consent(person(w.user()), ["newsletter"]);
  w.core.omitProtocolHeader = true;
  const run = await sync(w.inst);
  expect(run.ok).toBe(false);
  expect(run.error).toMatchObject({ code: "unsupported_protocol_version" });
});

test("the policy version in force is read at every sync", async () => {
  const w = await world();
  const id = w.user();
  expect((await sync(w.inst)).policyChanged).toBe(true);
  expect((await sync(w.inst)).policyChanged).toBe(false);
  expect(await entitled(w, id, "newsletter")).toBe("consent_missing");

  // A version without the newsletter comes into force.
  await w.core.approve(build.privacy, (declarations) =>
    declarations.filter((entry) => entry.id !== "newsletter"),
  );
  expect((await sync(w.inst)).policyChanged).toBe(true);
  expect(await entitled(w, id, "newsletter")).toBe("declaration_not_offered");
});

test("a request asks for the policy in the background while none is known", async () => {
  const w = await world();
  const id = w.user();
  const first = await w.call({ session: { user: id } }, () => userConsentTo(id, "account"));
  expect(first.value.reason).toBe("declaration_not_offered");
  w.clock.now += 31_000;
  // A decision notices that no policy is known and asks core after the response.
  const second = await w.call({ session: { user: id } }, () => consentTo("account"));
  expect(second.value.reason).toBe("declaration_not_offered");
  w.clock.now += 31_000;
  const third = await w.call({ session: { user: id } }, () => userConsentTo(id, "account"));
  expect(third.value.reason).toBe("ok");
  expect(w.core.calls.filter((call) => call.endsWith("/policy"))).toHaveLength(1);
});
