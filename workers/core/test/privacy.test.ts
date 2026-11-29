import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import {
  callAdmin,
  callUser,
  clearRecords,
  controlApp,
  identityToken,
  call,
  received,
  waitForReceived,
} from "./support/harness.ts";
import { registerFullApp, release, setUp, submission } from "./support/policy.ts";

const APP = "app-b";

beforeEach(async () => {
  await clearRecords();
  await controlApp(APP, { reset: true });
});

// Scope, principle 4; legal rule C2: "Stores no IP address or user agent with consent events".
test("nothing about a user's or administrator's client is stored or passed on", async () => {
  const headers = {
    "cf-connecting-ip": "203.0.113.77",
    "x-forwarded-for": "203.0.113.77",
    "x-real-ip": "203.0.113.77",
    "user-agent": "TellTaleAgent/9.9",
    referer: "https://referrer.example/page",
    cookie: "session=telltale-cookie",
  };
  await registerFullApp(APP);
  await setUp();
  await callAdmin("/setup", { headers });
  const released = await release(
    APP,
    await submission(
      APP,
      [{ name: "newsletter", instrument: "consent", text: "News." }],
      "additive",
    ),
  );
  await callAdmin("/purposes", {
    method: "PUT",
    body: { purpose: `${APP}/newsletter`, enabled: true },
    headers,
  });

  const opened = await call("/user/api/session", {
    method: "POST",
    token: await identityToken({ app: APP, user: "u1" }),
    protocol: null,
    headers,
  });
  const { token } = (await opened.json()) as { token: string };
  const policy = released.policyVersions[0]?.id;
  for (const [path, body] of [
    ["/choices", { purpose: `${APP}/newsletter`, granted: true, policy }],
    ["/notices", { policy }],
    ["/requests", { kind: "export" }],
  ] as const) {
    expect((await callUser(path, token, { body, headers })).status, path).toBe(201);
  }
  await waitForReceived(APP, (request) => request.path === "/export");
  await waitForReceived(APP, (request) => request.body?.["type"] === "request.created");

  const tables = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
  ).all<{ name: string }>();
  let dump = JSON.stringify(await received(APP));
  for (const { name } of tables.results) {
    dump += JSON.stringify((await env.DB.prepare(`SELECT * FROM "${name}"`).all()).results);
  }
  for (const key of (await env.CACHE.list()).keys) dump += await env.CACHE.get(key.name);
  for (const object of (await env.ARCHIVE.list()).objects) {
    dump += await (await env.ARCHIVE.get(object.key))?.text();
  }
  expect(dump).toContain(`person:${APP}/u1`);
  expect(dump).toContain("request_export");
  for (const trace of ["203.0.113.77", "TellTaleAgent", "referrer.example", "telltale-cookie"]) {
    expect(dump).not.toContain(trace);
  }
  // The identity token and the session token are not kept either: only the token's ID is.
  expect(dump).not.toContain(token);
  const seen = await env.DB.prepare("SELECT key FROM seen_tokens").all<{ key: string }>();
  expect(seen.results).toHaveLength(1);
  expect(seen.results[0]?.key.startsWith(`${APP}:`)).toBe(true);
});
