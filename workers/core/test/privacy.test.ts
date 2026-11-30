/**
 * No personal data beyond the ID (protocol §1): nothing about a client's address or browser is
 * stored or passed on, whoever calls.
 */
import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import { consentOf, inForce, privacyMd, proofOf, setUp, withdrawal } from "./support/fixtures.ts";
import {
  call,
  callAdmin,
  callUser,
  clearRecords,
  controlApp,
  identityToken,
  received,
  registerApp,
  waitForReceived,
} from "./support/harness.ts";

const APP = "app-b";
const TELLTALES = ["203.0.113.77", "TellTaleAgent", "referrer.example", "telltale-cookie"];

beforeEach(async () => {
  await clearRecords();
  await controlApp(APP, { reset: true });
});

test("nothing about a caller's client is stored or passed on", async () => {
  const headers = {
    "cf-connecting-ip": "203.0.113.77",
    "x-forwarded-for": "203.0.113.77",
    "x-real-ip": "203.0.113.77",
    "user-agent": "TellTaleAgent/9.9",
    referer: "https://referrer.example/page",
    cookie: "session=telltale-cookie",
  };
  await registerApp(APP, undefined, { baseUrl: `https://${APP}.test` });
  await setUp();
  await callAdmin("/setup", { headers });
  const version = await inForce(APP, privacyMd(APP));

  // The middleware: a consent with its proof, a withdrawal, reports.
  const built = await consentOf(APP, version, { subject: "device:v1" });
  const sent = await call(`/v1/apps/${APP}/consents`, {
    gate: APP,
    headers,
    body: { event: built.event, proof: built.proof, receipt: built.receipt },
  });
  expect(sent.status).toBe(201);
  await call("/v1/events", {
    gate: APP,
    headers,
    body: { events: [withdrawal(APP, "device:v1", ["newsletter"])] },
  });
  await call(`/v1/apps/${APP}/findings`, {
    gate: APP,
    headers,
    body: {
      findings: [
        {
          kind: "cookie",
          decision: "unknown",
          name: "_ga",
          where: { path: "/", source: "set_cookie" },
          count: 1,
          seenAt: new Date().toISOString(),
        },
      ],
    },
  });

  // The user in the privacy portal: a grant with a proof, a withdrawal, a request.
  const opened = await call("/user/api/session", {
    method: "POST",
    token: await identityToken({ app: APP, user: "u1" }),
    protocol: null,
    headers,
  });
  const { token } = (await opened.json()) as { token: string };
  const proof = proofOf({ surface: "portal", button: "confirm" });
  for (const [path, body] of [
    ["/consents", { declarations: ["newsletter"], proof }],
    ["/withdrawals", { declarations: ["newsletter"] }],
    ["/requests", { kind: "export" }],
  ] as const) {
    expect((await callUser(path, token, { body, headers })).status, path).toBe(201);
  }
  await waitForReceived(APP, (request) => request.path === "/export");

  // Every table of the database, and everything the app received.
  const tables = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
  ).all<{ name: string }>();
  let rows = 0;
  for (const { name } of tables.results) {
    const content = await env.DB.prepare(`SELECT * FROM "${name}"`).all();
    rows += content.results.length;
    const text = JSON.stringify(content.results);
    for (const telltale of TELLTALES) expect(text, name).not.toContain(telltale);
  }
  expect(rows).toBeGreaterThan(10);
  const delivered = JSON.stringify(await received(APP));
  for (const telltale of TELLTALES) expect(delivered).not.toContain(telltale);
});

test("no table has a column for an address, a user agent or free text about a party", async () => {
  await clearRecords();
  const columns = await env.DB.prepare(
    `SELECT m.name AS tbl, p.name AS col FROM sqlite_master AS m, pragma_table_info(m.name) AS p
     WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT LIKE '_cf_%'`,
  ).all<{ tbl: string; col: string }>();
  expect(columns.results.length).toBeGreaterThan(50);
  for (const { tbl, col } of columns.results) {
    expect(col, tbl).not.toMatch(
      /(^|_)(ip|address|agent|referrer|referer|comment|note|email|language)($|_)/i,
    );
  }
});
