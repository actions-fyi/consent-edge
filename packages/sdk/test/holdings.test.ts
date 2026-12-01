import { env } from "cloudflare:test";
import { expect, test } from "vitest";
import { HoldingsDocumentSchema, toTimestamp, type Holding } from "@consentedge/schema";
import * as v from "valibot";
import {
  ConfigurationError,
  declaration,
  holdingsOf,
  isRefused,
  maintain,
  outbound,
  userGuidance,
  withdraw,
  type ExportBundle,
} from "../src/index.ts";
import { processDeletions } from "../src/deletions.ts";
import { holdingsOfSubject } from "../src/holdings.ts";
import { seal } from "../src/labelled.ts";
import { processRequests } from "../src/requests.ts";
import { sweepRetention } from "../src/retention.ts";
import { sync } from "../src/sync.ts";
import {
  avatars,
  compose,
  editions,
  habits,
  jobs,
  pageViews,
  previews,
  users,
} from "./support/app.ts";
import { DAY, person, SITE_ORIGIN, world, type World } from "./support/harness.ts";

const BASE = `${SITE_ORIGIN}/consentedge`;
const SECRET = "a-secret-address@example.test";

/** Declaration code that hands a contact to the mailer and names it by the mailer's own ID. */
const subscribe = declaration("newsletter")(async (email: string, contact: string) => {
  const response = await outbound(
    "https://mailer.example/contacts",
    { method: "POST", body: JSON.stringify({ email }) },
    { ref: contact },
  );
  return response.status;
});

/** Declaration code that reports to the analytics host without a reference. */
const measure = declaration("performance-tracking")(async (path: string) => {
  await outbound("https://eu.analytics.example/collect", { method: "POST", body: path });
  return path;
});

async function signedIn(w: World, id: string, granted: readonly string[]) {
  await w.core.consent(person(id), granted);
  await sync(w.inst);
  return { session: { user: id }, consent: await w.gate.header(w.core, person(id)) };
}

function where(holdings: readonly Holding[]): string[] {
  return holdings.map(
    (holding) =>
      `${holding.declaration} ${holding.target.kind} ${holding.target.name} ${holding.ref}`,
  );
}

/** Writes labelled data of one user to every kind of place. */
async function spread(w: World, id: string, contact = `contact-${id}`): Promise<void> {
  const input = await signedIn(w, id, ["newsletter", "performance-tracking"]);
  const { value } = await w.call(input, async () => {
    const email = seal(SECRET, ["account"]);
    await users.insert({ id, email, created_at: w.clock.now });
    await users.update({ id }, { digest_day: "mon", digest_since: w.clock.now });
    await previews.put(`${id}:latest`, { to: SECRET, subject: "May" });
    await avatars.put(id, "png");
    await editions.put(`may-${id}`, { title: "May" });
    await pageViews.insert({ user_id: id, path: "/", seen_at: toTimestamp(w.clock.now) });
    return [await subscribe(email, contact), await measure("/pricing")];
  });
  expect(value.some(isRefused)).toBe(false);
}

test("every labelled write and every outbound send keeps a holding by owner, never the value", async () => {
  const w = await world();
  const id = w.user();
  await spread(w, id);
  const { value: document } = await w.call({ session: { user: id } }, () => holdingsOf());
  expect(v.is(HoldingsDocumentSchema, document)).toBe(true);
  expect(document).toMatchObject({ v: 0, app: "example", subject: person(id) });
  expect(where(document.holdings)).toEqual([
    `account store d1:DB.users ${id}`,
    `account store r2:FILES/avatar/ ${id}`,
    // A store about nobody names no owner: the party of the request is the owner.
    `catalogue store kv:CACHE/edition: may-${id}`,
    `newsletter host mailer.example contact-${id}`,
    `newsletter store d1:DB.users ${id}`,
    `newsletter store kv:CACHE/preview: ${id}:latest`,
    // No reference was given for the analytics host.
    "performance-tracking host eu.analytics.example -",
    `performance-tracking store d1:DB.page_views ${id}`,
  ]);
  for (const holding of document.holdings) expect(holding.heldAt).toBe(toTimestamp(w.clock.now));
  // A holding names where the data is, never the data.
  expect(JSON.stringify(document)).not.toContain(SECRET);
  const table = await env.DB.prepare(`SELECT * FROM ${w.inst.t.holdings}`).all();
  expect(JSON.stringify(table.results)).not.toContain(SECRET);

  // Holding the same thing again renews the time and adds nothing.
  w.clock.now += DAY;
  await w.call({ session: { user: id }, consent: await w.gate.header(w.core, person(id)) }, () =>
    avatars.put(id, "png2"),
  );
  const again = await holdingsOfSubject(w.inst, person(id));
  expect(again).toHaveLength(8);
  expect(again.find((holding) => holding.target.name === avatars.id)?.heldAt).toBe(
    toTimestamp(w.clock.now),
  );
});

test("the owner is the subject the row or the key names, not the party that wrote", async () => {
  const w = await world();
  const [admin, other] = [w.user(), w.user()];
  const input = await signedIn(w, admin, ["newsletter"]);
  await w.call(input, async () => {
    await users.insert({ id: other, email: "x", created_at: w.clock.now });
    await previews.put(other, { to: "x", subject: "y" });
    // A write that names no row by its key is held for the party that wrote.
    await users.update({ email: "x" }, { digest_day: "tue" });
  });
  expect(where(await holdingsOfSubject(w.inst, person(other)))).toEqual([
    `account store d1:DB.users ${other}`,
    `newsletter store kv:CACHE/preview: ${other}`,
  ]);
  expect(where(await holdingsOfSubject(w.inst, person(admin)))).toEqual([
    "newsletter store d1:DB.users -",
  ]);
  // Another user's holdings can be asked for by session or by subject ID.
  const { value } = await w.call(input, async () => [
    (await holdingsOf({ user: other })).holdings.length,
    (await holdingsOf(person(other))).holdings.length,
  ]);
  expect(value).toEqual([2, 2]);
});

test("a write that is refused keeps no holding, and a bad reference is refused", async () => {
  const w = await world();
  const id = w.user();
  const input = await signedIn(w, id, []);
  const { value } = await w.call(input, async () => [
    await previews.put(id, { to: "a", subject: "b" }),
    await subscribe("a", "contact-1"),
  ]);
  expect(value.every(isRefused)).toBe(true);
  expect(await holdingsOfSubject(w.inst, person(id))).toEqual([]);

  w.clock.now += DAY;
  const granted = await signedIn(w, id, ["newsletter"]);
  const bad = await w.call(granted, async () => {
    try {
      return await subscribe("a", "line\nbreak");
    } catch (error) {
      return error instanceof ConfigurationError ? "refused" : "other";
    }
  });
  expect(bad.value).toBe("refused");
  expect(w.outbound).toEqual([]);
});

test("a queue message is held while it is in transit", async () => {
  const w = await world();
  const id = w.user();
  const input = await signedIn(w, id, ["newsletter"]);
  const user = seal({ email: "q@example.test", locale: "en" }, ["account"]);
  await w.call(input, async () =>
    jobs.send(await compose(user, { title: "May" }), { ref: "job-7" }),
  );
  expect(where(await holdingsOfSubject(w.inst, person(id)))).toEqual([
    "newsletter store queue:JOBS job-7",
  ]);
  const message = {
    consentedge: 0,
    labels: ["account", "catalogue", "newsletter"],
    body: { to: "q@example.test", subject: "New: May" },
    party: { subject: person(id), actor: person(id), authority: [] },
    region: "DE",
    gpc: false,
    ref: "job-7",
  };
  await w.background(() => jobs.receive({ body: message }, () => "handled"));
  expect(await holdingsOfSubject(w.inst, person(id))).toEqual([]);
});

test("a withdrawal deletes what the SDK controls and sends core a task for each manual step", async () => {
  const w = await world();
  const id = w.user();
  await spread(w, id);
  const stale = await w.gate.header(w.core, person(id));
  const { value } = await w.call({ session: { user: id }, consent: stale }, async () => {
    await withdraw(["newsletter"]);
    return userGuidance(["newsletter", "performance-tracking"]);
  });
  // The guidance for the user comes from the policy: the analytics host is theirs to clear.
  expect(value).toEqual([
    {
      declaration: "performance-tracking",
      kind: "host",
      pattern: "*.analytics.example",
      text: "Sign in and delete your profile.",
      link: "https://privacy.analytics.example/delete",
    },
  ]);
  // After the response: the stores of the declaration are erased, and their holdings dropped.
  expect(await env.CACHE.get(`preview:${id}:latest`)).toBeNull();
  expect(where(await holdingsOfSubject(w.inst, person(id)))).toEqual([
    `account store d1:DB.users ${id}`,
    `account store r2:FILES/avatar/ ${id}`,
    `catalogue store kv:CACHE/edition: may-${id}`,
    // The mailer is not the SDK's to delete at: the holding stays until the task is done.
    `newsletter host mailer.example contact-${id}`,
    "performance-tracking host eu.analytics.example -",
    `performance-tracking store d1:DB.page_views ${id}`,
  ]);
  const tasks = [...w.core.tasks.values()];
  expect(tasks).toMatchObject([
    {
      status: "open",
      task: {
        v: 0,
        app: "example",
        subject: person(id),
        declaration: "newsletter",
        target: { kind: "host", name: "mailer.example" },
        ref: `contact-${id}`,
        instructions: "Remove the contact from the mailing list by its reference.",
        cause: "withdrawal",
      },
    },
  ]);
  expect(tasks[0]?.task).not.toHaveProperty("request");
  // Carried out once: another run makes no second task.
  await processDeletions(w.inst);
  await w.background(() => maintain());
  expect(w.core.tasks.size).toBe(1);

  // The privacy contact marks the task done; core tells the app; the holding goes.
  const webhook = w.core.markDone(tasks[0]?.id ?? "");
  const response = await w.send(await w.core.signedRequest("POST", `${BASE}/webhooks`, webhook));
  expect(response.status).toBe(204);
  expect(where(await holdingsOfSubject(w.inst, person(id)))).not.toContain(
    `newsletter host mailer.example contact-${id}`,
  );
});

test("a withdrawal does not wait for core: the task rests in the app and the scheduled run delivers it", async () => {
  const w = await world();
  const id = w.user();
  await spread(w, id);
  const stale = await w.gate.header(w.core, person(id));
  w.core.reachable = false;
  const made = w.clock.now;
  const { response } = await w.call({ session: { user: id }, consent: stale }, () =>
    withdraw(["newsletter"]),
  );
  expect(response.status).toBe(204);
  expect(w.core.tasks.size).toBe(0);
  // Automatic deletion did not wait either.
  expect(await env.CACHE.get(`preview:${id}:latest`)).toBeNull();

  // Scheduled runs offer it again, for as long as it takes.
  for (let run = 0; run < 3; run++) {
    w.clock.now += 30 * DAY;
    const result = await w.background(() => maintain());
    expect(result).toMatchObject({ sync: { ok: false }, waiting: 2 });
  }
  expect(w.core.tasks.size).toBe(0);
  expect(w.core.waiting).toEqual([]);

  w.core.reachable = true;
  w.core.unknownDeclarations.add("newsletter");
  w.clock.now += DAY;
  // Core takes the task; the withdrawal is refused for a reason that may pass and still waits.
  expect(await w.background(() => maintain())).toMatchObject({ waiting: 1 });
  expect(w.core.tasks.size).toBe(1);
  expect(w.core.waiting).toEqual([
    { waiting: 1, since: toTimestamp(made), reportedAt: toTimestamp(w.clock.now) },
  ]);

  w.core.unknownDeclarations.clear();
  w.clock.now += DAY;
  expect(await w.background(() => maintain())).toMatchObject({ waiting: 0 });
  expect(w.core.eventsOf(person(id)).some((event) => event.type === "withdrawn")).toBe(true);
  // Nothing waits any more: that is said once, and then no more.
  expect(w.core.waiting.at(-1)).toEqual({
    waiting: 0,
    since: null,
    reportedAt: toTimestamp(w.clock.now),
  });
  const reports = w.core.waiting.length;
  await w.background(() => maintain());
  expect(w.core.waiting).toHaveLength(reports);
});

test("a task whose webhook was lost is closed by the scheduled run", async () => {
  const w = await world();
  const id = w.user();
  await spread(w, id);
  const stale = await w.gate.header(w.core, person(id));
  await w.call({ session: { user: id }, consent: stale }, () => withdraw(["newsletter"]));
  const [task] = [...w.core.tasks.values()];
  w.core.markDone(task?.id ?? "");
  expect(await w.background(() => maintain())).toMatchObject({ tasksDone: 1 });
  expect(where(await holdingsOfSubject(w.inst, person(id)))).not.toContain(
    `newsletter host mailer.example contact-${id}`,
  );
  expect(await w.background(() => maintain())).toMatchObject({ tasksDone: 0 });
});

test("an erasure is the app's part done when its tasks were sent, and names how many", async () => {
  const w = await world();
  const [gone, stays] = [w.user(), w.user()];
  await spread(w, gone);
  await spread(w, stays);
  const request = `req_${gone}`;
  w.core.erasures.set(request, person(gone));
  const body = { request, subject: person(gone), deadline: toTimestamp(w.clock.now + 30 * DAY) };

  // Core takes the request but cannot be reached for the tasks: the request is not done yet.
  const signed = await w.core.signedRequest("POST", `${BASE}/erase`, body);
  w.core.reachable = false;
  expect((await w.send(signed)).status).toBe(202);
  // Everything the SDK controls is gone at once.
  expect(await env.DB.prepare("SELECT 1 FROM users WHERE id = ?").bind(gone).first()).toBeNull();
  expect(await env.FILES.head(`avatar/${gone}`)).toBeNull();
  // Many runs without core are no failure of the request.
  for (let run = 0; run < 8; run++) await processRequests(w.inst);
  const local = (): Promise<{ status: string; attempts: number } | null> =>
    env.DB.prepare(`SELECT status, attempts FROM ${w.inst.t.requests} WHERE id = ?`)
      .bind(request)
      .first();
  expect(await local()).toEqual({ status: "in_progress", attempts: 0 });

  w.core.reachable = true;
  expect(await processRequests(w.inst)).toEqual({ completed: 1, open: 0 });
  // Both hosts hold data of the party. The mailer is a manual step; the analytics host is the
  // user's own to clear, so no task is made for it.
  expect([...w.core.tasks.values()]).toMatchObject([
    {
      status: "open",
      task: {
        declaration: "newsletter",
        target: { kind: "host", name: "mailer.example" },
        ref: `contact-${gone}`,
        cause: "erasure",
        request,
      },
    },
  ]);
  expect(w.core.statusReports.get(request)?.at(-1)).toMatchObject({
    status: "completed",
    tasks: 1,
  });
  // What is left: the holding of the open task and the one the user clears.
  expect(where(await holdingsOfSubject(w.inst, person(gone)))).toEqual([
    `newsletter host mailer.example contact-${gone}`,
    "performance-tracking host eu.analytics.example -",
  ]);
  expect(await holdingsOfSubject(w.inst, person(stays))).toHaveLength(8);
  expect(await env.FILES.head(`avatar/${stays}`)).not.toBeNull();
});

test("a holding at a store that names no subject is deleted by its reference", async () => {
  const w = await world();
  const id = w.user();
  await spread(w, id);
  const request = `req_${id}`;
  w.core.erasures.set(request, person(id));
  expect(await env.CACHE.get(`edition:may-${id}`)).not.toBeNull();
  await w.send(
    await w.core.signedRequest("POST", `${BASE}/erase`, {
      request,
      subject: person(id),
      deadline: toTimestamp(w.clock.now + DAY),
    }),
  );
  expect(await env.CACHE.get(`edition:may-${id}`)).toBeNull();
});

test("an export says what the app holds of the party, and where", async () => {
  const bundles: ExportBundle[] = [];
  const w = await world({
    deliverExport: async (bundle) => {
      bundles.push(bundle);
      return {
        url: "https://files.example.test/export.json",
        expiresAt: toTimestamp(Date.parse(bundle.generatedAt) + DAY),
      };
    },
  });
  const id = w.user();
  await spread(w, id);
  await w.send(
    await w.core.signedRequest("POST", `${BASE}/export`, {
      request: `req_${id}`,
      subject: person(id),
      deadline: toTimestamp(w.clock.now + DAY),
    }),
  );
  expect(v.is(HoldingsDocumentSchema, bundles[0]?.holdings)).toBe(true);
  expect(where(bundles[0]?.holdings.holdings ?? [])).toContain(
    `newsletter host mailer.example contact-${id}`,
  );
  expect(bundles[0]?.holdings.holdings).toHaveLength(8);
});

test("a later decline ends the consent like a withdrawal; a first decline ends nothing", async () => {
  const w = await world();
  const [later, first] = [w.user(), w.user()];
  await spread(w, later);
  // `first` never allowed the newsletter; data about it was written by somebody else.
  await env.CACHE.put(
    `preview:${first}`,
    JSON.stringify({ consentedge: 0, labels: ["newsletter"], body: { to: "a", subject: "b" } }),
  );
  w.clock.now += DAY;
  await w.core.consent(person(later), ["performance-tracking"]);
  await w.core.consent(person(first), []);
  const run = await sync(w.inst);
  expect(run.deletions).toEqual({ done: 1, superseded: 0, failed: 0, tasks: 1 });
  expect(await env.CACHE.get(`preview:${later}:latest`)).toBeNull();
  expect(await env.CACHE.get(`preview:${first}`)).not.toBeNull();
  expect([...w.core.tasks.values()]).toMatchObject([
    { task: { subject: person(later), declaration: "newsletter", cause: "withdrawal" } },
  ]);
});

test("what the app deletes itself, and what the retention sweep removes, is no longer held", async () => {
  const w = await world();
  const id = w.user();
  const input = await signedIn(w, id, ["newsletter", "performance-tracking", "reading-habits"]);
  await w.call(input, async () => {
    await users.insert({ id, email: "x", created_at: w.clock.now });
    await previews.put(id, { to: "a", subject: "b" });
    await habits.put(id, { top: "news" });
    await pageViews.insert({ user_id: id, path: "/", seen_at: toTimestamp(w.clock.now) });
  });
  await w.call(input, async () => {
    await habits.delete(id);
    await users.delete({ id });
  });
  expect(where(await holdingsOfSubject(w.inst, person(id)))).toEqual([
    `newsletter store kv:CACHE/preview: ${id}`,
    `performance-tracking store d1:DB.page_views ${id}`,
  ]);
  // Page views are kept for 30 days, previews for 90.
  w.clock.now += 31 * DAY;
  await sweepRetention(w.inst);
  expect(where(await holdingsOfSubject(w.inst, person(id)))).toEqual([
    `newsletter store kv:CACHE/preview: ${id}`,
  ]);
});
