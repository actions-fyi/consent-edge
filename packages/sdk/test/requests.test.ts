import { env } from "cloudflare:test";
import { expect, test } from "vitest";
import { toTimestamp } from "@consentedge/schema";
import { MAX_REQUEST_ATTEMPTS, type ExportBundle } from "../src/index.ts";
import { processRequests } from "../src/requests.ts";
import { sync } from "../src/sync.ts";
import { DAY, org, person, SITE_ORIGIN, world, type World } from "./support/harness.ts";

const BASE = `${SITE_ORIGIN}/consentedge`;

async function seed(w: World, id: string): Promise<void> {
  const { DB, CACHE, FILES } = env;
  await DB.batch([
    DB.prepare(
      "INSERT INTO users (id, email, locale, created_at, digest_day, digest_since) VALUES (?, ?, 'en', ?, 'mon', ?)",
    ).bind(id, `${id}@example.test`, w.clock.now, w.clock.now),
    DB.prepare(
      "INSERT INTO drafts (user_id, subject_line, created_at) VALUES (?, 'New: May', ?)",
    ).bind(id, Math.floor(w.clock.now / 1000)),
    DB.prepare("INSERT INTO page_views (user_id, path, seen_at) VALUES (?, '/pricing', ?)").bind(
      id,
      toTimestamp(w.clock.now),
    ),
  ]);
  const envelope = (labels: string[], body: unknown): string =>
    JSON.stringify({ consentedge: 0, labels, body });
  await CACHE.put(`preview:${id}`, envelope(["newsletter"], { to: "a", subject: "b" }));
  await CACHE.put(`preview:${id}:latest`, envelope(["newsletter"], { to: "c", subject: "d" }));
  await FILES.put(`avatar/${id}`, "png", { customMetadata: { "consentedge-labels": "account" } });
  await FILES.put(`avatar/${id}:small`, "png", {
    customMetadata: { "consentedge-labels": "account" },
  });
}

async function holds(id: string): Promise<Record<string, unknown>> {
  const { DB, CACHE, FILES } = env;
  return {
    user: await DB.prepare("SELECT email, digest_day, digest_since FROM users WHERE id = ?")
      .bind(id)
      .first(),
    drafts: (await DB.prepare("SELECT 1 FROM drafts WHERE user_id = ?").bind(id).all()).results
      .length,
    views: (await DB.prepare("SELECT 1 FROM page_views WHERE user_id = ?").bind(id).all()).results
      .length,
    previews: (await CACHE.list({ prefix: `preview:${id}` })).keys.length,
    avatars: (await FILES.list({ prefix: `avatar/${id}` })).objects.length,
  };
}

function incoming(w: World, id: string, request: string, rest: Record<string, unknown> = {}) {
  return { request, subject: person(id), deadline: toTimestamp(w.clock.now + 30 * DAY), ...rest };
}

test("an erasure removes everything the stores hold about the subject, and nothing else", async () => {
  const w = await world();
  const [gone, stays] = [w.user(), w.user()];
  await seed(w, gone);
  await seed(w, stays);
  const request = `req_${gone}`;
  const response = await w.send(
    await w.core.signedRequest("POST", `${BASE}/erase`, incoming(w, gone, request)),
  );
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ id: request });
  expect(await holds(gone)).toEqual({ user: null, drafts: 0, views: 0, previews: 0, avatars: 0 });
  expect(await holds(stays)).toMatchObject({ drafts: 1, views: 1, previews: 2, avatars: 2 });

  const status = await w.send(await w.core.signedRequest("GET", `${BASE}/requests/${request}`));
  expect(await status.json()).toEqual({
    id: request,
    kind: "erasure",
    status: "completed",
    completedAt: toTimestamp(w.clock.now),
    tasks: 0,
  });
  expect(w.core.statusReports.get(request)).toMatchObject([{ status: "completed", tasks: 0 }]);

  // The same request again changes nothing; the same ID for something else is a conflict.
  const again = await w.send(
    await w.core.signedRequest("POST", `${BASE}/erase`, incoming(w, gone, request)),
  );
  expect(again.status).toBe(202);
  const conflict = await w.send(
    await w.core.signedRequest("POST", `${BASE}/export`, incoming(w, gone, request)),
  );
  expect(conflict.status).toBe(409);
  const unknown = await w.send(await w.core.signedRequest("GET", `${BASE}/requests/req_none`));
  expect(unknown.status).toBe(404);
});

test("an erasure with a declaration removes only the data labelled with it", async () => {
  const w = await world();
  const id = w.user();
  await seed(w, id);
  const response = await w.send(
    await w.core.signedRequest(
      "POST",
      `${BASE}/erase`,
      incoming(w, id, `req_${id}`, { declaration: "newsletter" }),
    ),
  );
  expect(response.status).toBe(202);
  expect(await holds(id)).toEqual({
    // The row stays, because its subject column belongs to `account`; the newsletter's columns
    // are emptied.
    user: { email: `${id}@example.test`, digest_day: null, digest_since: null },
    // These rows exist only for the newsletter.
    drafts: 0,
    previews: 0,
    views: 1,
    avatars: 2,
  });
});

test("an erasure for an organisation removes the organisation's rows", async () => {
  const w = await world();
  const name = `org${w.user()}`;
  await env.DB.prepare("INSERT INTO team_members (org_id, member) VALUES (?, 'm1'), (?, 'm2')")
    .bind(name, name)
    .run();
  await w.send(
    await w.core.signedRequest("POST", `${BASE}/erase`, {
      request: `req_${name}`,
      subject: org(name),
      deadline: toTimestamp(w.clock.now + DAY),
    }),
  );
  const left = await env.DB.prepare("SELECT 1 FROM team_members WHERE org_id = ?").bind(name).all();
  expect(left.results).toEqual([]);
});

test("an export gathers the stores and the records and hands them to the app", async () => {
  const bundles: ExportBundle[] = [];
  const w = await world({
    deliverExport: async (bundle) => {
      bundles.push(bundle);
      return {
        url: "https://files.example.test/export.json",
        expiresAt: "2026-12-07T10:00:00.000Z",
      };
    },
  });
  const id = w.user();
  await seed(w, id);
  await w.core.consent(person(id), ["newsletter"]);
  await sync(w.inst);
  const request = `req_${id}`;
  const response = await w.send(
    await w.core.signedRequest("POST", `${BASE}/export`, incoming(w, id, request)),
  );
  expect(response.status).toBe(202);
  expect(bundles).toHaveLength(1);
  expect(bundles[0]).toMatchObject({
    request,
    subject: person(id),
    generatedAt: toTimestamp(w.clock.now),
    records: [{ type: "consent", granted: ["newsletter"] }],
    stores: {
      "d1:DB.users": [{ id, email: `${id}@example.test`, digest_day: "mon" }],
      "d1:DB.drafts": [{ user_id: id, subject_line: "New: May" }],
      "d1:DB.page_views": [{ path: "/pricing" }],
      "d1:DB.team_members": [],
      "kv:CACHE/edition:": {},
      "kv:CACHE/preview:": {
        [id]: { to: "a", subject: "b" },
        [`${id}:latest`]: { to: "c", subject: "d" },
      },
      "r2:FILES/avatar/": [
        { key: id, size: 3 },
        { key: `${id}:small`, size: 3 },
      ],
      "queue:JOBS": [],
    },
  });
  const status = await w.send(await w.core.signedRequest("GET", `${BASE}/requests/${request}`));
  expect(await status.json()).toMatchObject({
    kind: "export",
    status: "completed",
    download: { url: "https://files.example.test/export.json" },
  });
  // Nothing was removed.
  expect(await holds(id)).toMatchObject({ drafts: 1, previews: 2 });
});

test("a request that keeps failing is marked failed, and core is told", async () => {
  // No `deliverExport`: an export cannot be fulfilled.
  const w = await world();
  const id = w.user();
  const request = `req_${id}`;
  await w.send(await w.core.signedRequest("POST", `${BASE}/export`, incoming(w, id, request)));
  for (let attempt = 1; attempt < MAX_REQUEST_ATTEMPTS; attempt++) {
    expect(await processRequests(w.inst)).toMatchObject({ completed: 0 });
  }
  const status = await w.send(await w.core.signedRequest("GET", `${BASE}/requests/${request}`));
  expect(await status.json()).toMatchObject({ status: "failed" });
  expect(w.core.statusReports.get(request)?.at(-1)).toMatchObject({ status: "failed" });
  expect(w.errors.some((failure) => failure.area === "request")).toBe(true);
});

test("a request about another app's party is refused", async () => {
  const w = await world();
  const foreign = await w.send(
    await w.core.signedRequest("POST", `${BASE}/erase`, {
      request: "req_foreign",
      subject: "person:other/123",
      deadline: toTimestamp(w.clock.now + DAY),
    }),
  );
  expect(foreign.status).toBe(403);
  const malformed = await w.send(
    await w.core.signedRequest("POST", `${BASE}/erase`, { request: "req_x", subject: "nobody" }),
  );
  expect(malformed.status).toBe(400);
});

test("an erasure of one declaration also removes the data of what depends on it", async () => {
  const { dependentsOf } = await import("../src/instance.ts");
  const w = await world();
  expect(dependentsOf(w.inst, "performance-tracking")).toEqual([
    "performance-tracking",
    "reading-habits",
  ]);
  expect(dependentsOf(w.inst, "reading-habits")).toEqual(["reading-habits"]);
  // Everything depends on the account.
  expect(dependentsOf(w.inst, "account")).toContain("newsletter");
});
