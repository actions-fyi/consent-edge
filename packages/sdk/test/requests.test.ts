import { toTimestamp } from "@consentedge/schema";
import { expect, test } from "vitest";
import { MAX_REQUEST_ATTEMPTS, type EraseScope, type ExportBundle } from "../src/index.ts";
import {
  ALICE,
  APP_BASE,
  ERASES_NOTHING,
  harness,
  NEWSLETTER,
  type Harness,
} from "./support/fixtures.ts";

const BASE = { basePath: "/consentedge" };

function deadline(h: Harness): string {
  return toTimestamp(h.clock.now() + 30 * 24 * 60 * 60 * 1000);
}

/** An app table with real rows, to export from and erase in. */
async function appTable(h: Harness): Promise<string> {
  const table = `${h.prefix}app_newsletter`;
  await h.db.exec(`CREATE TABLE ${table} (user_id TEXT, email TEXT)`);
  await h.db.batch([
    h.db.prepare(`INSERT INTO ${table} VALUES (?, ?)`).bind(ALICE, "kept-out-of-records"),
    h.db.prepare(`INSERT INTO ${table} VALUES (?, ?)`).bind("person:example/bob", "other"),
  ]);
  return table;
}

test("POST /export gathers every store's data and reports a download link", async () => {
  const bundles: ExportBundle[] = [];
  let table = "";
  const h = await harness({
    stores: {
      "d1:newsletter": {
        export: async ({ subject }) =>
          (await h.db.prepare(`SELECT email FROM ${table} WHERE user_id = ?`).bind(subject).all())
            .results,
      },
      "d1:profile": { export: () => Promise.resolve({ name: "A." }) },
      "d1:summaries": {},
    },
    deliverExport: (bundle) => {
      bundles.push(bundle);
      return Promise.resolve({
        url: "https://files.test/exports/req_1",
        expiresAt: toTimestamp(h.clock.now() + 3600_000),
      });
    },
  });
  table = await appTable(h);
  await h.ce.sync();
  const granted = await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  const handle = h.ce.handler(BASE);

  const body = { request: "req_1", subject: ALICE, deadline: deadline(h) };
  const accepted = await handle(await h.core.signedRequest("POST", `${APP_BASE}/export`, body));
  expect(accepted.status).toBe(202);
  expect(await accepted.json()).toEqual({ id: "req_1" });

  expect(bundles).toEqual([
    {
      request: "req_1",
      subject: ALICE,
      generatedAt: toTimestamp(h.clock.now()),
      records: [granted],
      stores: {
        "d1:newsletter": [{ email: "kept-out-of-records" }],
        "d1:profile": { name: "A." },
      },
    },
  ]);

  const status = await handle(await h.core.signedRequest("GET", `${APP_BASE}/requests/req_1`));
  expect(status.status).toBe(200);
  expect(await status.json()).toEqual({
    id: "req_1",
    kind: "export",
    status: "completed",
    completedAt: toTimestamp(h.clock.now()),
    download: {
      url: "https://files.test/exports/req_1",
      expiresAt: toTimestamp(h.clock.now() + 3600_000),
    },
  });

  // Core repeating the call does not run the export again.
  const repeat = await handle(await h.core.signedRequest("POST", `${APP_BASE}/export`, body));
  expect(repeat.status).toBe(202);
  expect(bundles).toHaveLength(1);
});

test("POST /erase erases the subject's data in every store", async () => {
  const scopes: [string, EraseScope][] = [];
  let table = "";
  const h = await harness({
    stores: {
      "d1:newsletter": {
        erase: async (scope) => {
          scopes.push(["d1:newsletter", scope]);
          await h.db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(scope.subject).run();
        },
      },
      "d1:profile": { erase: (scope) => Promise.resolve(void scopes.push(["d1:profile", scope])) },
      "d1:summaries": ERASES_NOTHING,
    },
  });
  table = await appTable(h);
  await h.ce.sync();
  await h.ce.grant({ subject: ALICE, purpose: NEWSLETTER });
  const handle = h.ce.handler(BASE);

  const response = await handle(
    await h.core.signedRequest("POST", `${APP_BASE}/erase`, {
      request: "req_2",
      subject: ALICE,
      deadline: deadline(h),
    }),
  );
  expect(response.status).toBe(202);
  expect(scopes).toEqual([
    ["d1:newsletter", { subject: ALICE }],
    ["d1:profile", { subject: ALICE }],
  ]);
  const { results } = await h.db.prepare(`SELECT user_id FROM ${table}`).all();
  expect(results).toEqual([{ user_id: "person:example/bob" }]);

  const status = await handle(await h.core.signedRequest("GET", `${APP_BASE}/requests/req_2`));
  expect(await status.json()).toMatchObject({ id: "req_2", kind: "erasure", status: "completed" });
  // The consent records themselves are evidence and are kept.
  expect(await h.ce.events(ALICE)).toHaveLength(1);
});

test("erasing one purpose touches only the items stored for that purpose alone", async () => {
  const scopes: [string, EraseScope][] = [];
  const record = (store: string) => (scope: EraseScope) =>
    Promise.resolve(void scopes.push([store, scope]));
  const h = await harness({
    stores: {
      "d1:newsletter": { erase: record("d1:newsletter") },
      // `contact.email` in the profile is also kept for the account: not erased.
      "d1:profile": { erase: record("d1:profile") },
      "d1:summaries": { erase: record("d1:summaries") },
    },
  });
  await h.ce.sync();
  await h.ce.handler(BASE)(
    await h.core.signedRequest("POST", `${APP_BASE}/erase`, {
      request: "req_3",
      subject: ALICE,
      purpose: NEWSLETTER,
      deadline: deadline(h),
    }),
  );
  expect(scopes).toEqual([
    ["d1:newsletter", { subject: ALICE, purpose: NEWSLETTER, items: ["contact.email"] }],
  ]);
});

test("the endpoints require core's signature", async () => {
  const erased: string[] = [];
  const h = await harness({
    stores: {
      "d1:newsletter": { erase: ({ subject }) => Promise.resolve(void erased.push(subject)) },
      "d1:profile": ERASES_NOTHING,
      "d1:summaries": ERASES_NOTHING,
    },
  });
  await h.ce.sync();
  const handle = h.ce.handler(BASE);
  const body = { request: "req_4", subject: ALICE, deadline: deadline(h) };

  const unsigned = await h.core.signedRequest("POST", `${APP_BASE}/erase`, body, {
    omitSignature: true,
  });
  expect((await handle(unsigned)).status).toBe(401);
  const tampered = await h.core.signedRequest("POST", `${APP_BASE}/erase`, body, {
    sentBody: JSON.stringify({ ...body, subject: "person:example/bob" }),
  });
  expect((await handle(tampered)).status).toBe(401);
  const plainStatus = new Request(`${APP_BASE}/requests/req_4`, {
    headers: { "Consentedge-Protocol": "0" },
  });
  expect((await handle(plainStatus)).status).toBe(401);
  expect(erased).toEqual([]);

  // Signed, but not a valid body, or for a subject of another app.
  const invalid = await h.core.signedRequest("POST", `${APP_BASE}/erase`, { subject: ALICE });
  expect((await handle(invalid)).status).toBe(400);
  const foreign = await h.core.signedRequest("POST", `${APP_BASE}/erase`, {
    ...body,
    subject: "person:other/alice",
  });
  expect((await handle(foreign)).status).toBe(403);
  // An ID that is in use for something else is a conflict.
  await handle(await h.core.signedRequest("POST", `${APP_BASE}/erase`, body));
  const reused = await h.core.signedRequest("POST", `${APP_BASE}/export`, body);
  expect((await handle(reused)).status).toBe(409);
  // Unknown requests and paths.
  const unknown = await h.core.signedRequest("GET", `${APP_BASE}/requests/nope`);
  expect((await handle(unknown)).status).toBe(404);
  expect((await handle(new Request(`${APP_BASE}/other`))).status).toBe(404);
  expect((await handle(new Request("https://app.test/elsewhere/export"))).status).toBe(404);
  expect(erased).toEqual([ALICE]);
});

test("a failing request is retried by the scheduled run and fails for good after the limit", async () => {
  let fail = true;
  const h = await harness({
    stores: {
      "d1:newsletter": {
        erase: () => (fail ? Promise.reject(new Error("down")) : Promise.resolve()),
      },
      "d1:profile": ERASES_NOTHING,
      "d1:summaries": ERASES_NOTHING,
    },
  });
  await h.ce.sync();
  const handle = h.ce.handler(BASE);
  const status = async (id: string): Promise<unknown> =>
    (
      (await (
        await handle(await h.core.signedRequest("GET", `${APP_BASE}/requests/${id}`))
      ).json()) as { status: string }
    ).status;

  const body = { request: "req_5", subject: ALICE, deadline: deadline(h) };
  expect((await handle(await h.core.signedRequest("POST", `${APP_BASE}/erase`, body))).status).toBe(
    202,
  );
  expect(await status("req_5")).toBe("pending");
  expect(h.errors.map((failure) => failure.area)).toEqual(["request"]);

  fail = false;
  expect(await h.ce.processRequests()).toEqual({ completed: 1, open: 0 });
  expect(await status("req_5")).toBe("completed");

  // Without a way to deliver an export, the request cannot complete.
  await handle(
    await h.core.signedRequest("POST", `${APP_BASE}/export`, { ...body, request: "req_6" }),
  );
  for (let attempt = 1; attempt < MAX_REQUEST_ATTEMPTS; attempt++) await h.ce.processRequests();
  expect(await status("req_6")).toBe("failed");
});

test("a request announced by webhook is fulfilled by the scheduled run", async () => {
  const erased: string[] = [];
  const h = await harness({
    stores: {
      "d1:newsletter": { erase: ({ subject }) => Promise.resolve(void erased.push(subject)) },
      "d1:profile": ERASES_NOTHING,
      "d1:summaries": ERASES_NOTHING,
    },
  });
  await h.ce.sync();
  const handle = h.ce.handler(BASE);
  await handle(
    await h.core.signedRequest("POST", `${APP_BASE}/webhooks`, {
      v: 0,
      id: "wh_r",
      sentAt: toTimestamp(h.clock.now()),
      type: "request.created",
      request: "req_7",
      kind: "erasure",
      subject: ALICE,
      deadline: deadline(h),
    }),
  );
  expect(erased).toEqual([]);
  const run = await h.ce.scheduled();
  expect(run.requests).toEqual({ completed: 1, open: 0 });
  expect(erased).toEqual([ALICE]);
});
