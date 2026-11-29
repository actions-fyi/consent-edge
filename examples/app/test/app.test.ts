/**
 * The shop on its own, in workerd with its real local database and no core in reach: what it
 * answers before it has ever synced, and that nothing it does on a request path waits for core.
 * The flows that involve core are the end-to-end tests in `e2e/`.
 */
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { expect, test } from "vitest";
import worker from "../src/index.ts";

const ORIGIN = "https://shop.example.com";

async function call(
  path: string,
  options: { method?: string; body?: unknown; token?: string } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await exports.default.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers: {
        ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    }),
  );
  const text = await response.text();
  return {
    status: response.status,
    body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
  };
}

async function signIn(user: string): Promise<string> {
  const { status, body } = await call("/sign-in", { body: { user } });
  expect(status).toBe(200);
  return String(body["token"]);
}

test("sign-in and entitlement checks answer without core", async () => {
  const signedIn = await call("/sign-in", { body: { user: "alice" } });
  expect(signedIn.status).toBe(200);
  expect(signedIn.body).toMatchObject({ person: "person:shop/alice", org: null, prompts: [] });
  const token = String(signedIn.body["token"]);

  // Nothing is published as far as the shop knows, so every purpose is off, with the reason.
  const account = await call("/account", { token });
  expect(account.status).toBe(403);
  expect(account.body).toMatchObject({ purpose: "shop/account", reason: "purpose_unknown" });
  const newsletter = await call("/newsletter", {
    method: "PUT",
    token,
    body: { topics: ["offers"] },
  });
  expect(newsletter.status).toBe(403);
  expect(newsletter.body).toMatchObject({ purpose: "shop/newsletter", reason: "purpose_unknown" });

  const mine = await call("/my-data", { token });
  expect(mine.status).toBe(200);
  expect(mine.body).toMatchObject({
    stores: { "d1:accounts": null, "d1:newsletter": null, "d1:page_views": [] },
    features: { newsletter: false, "team-notes": false },
  });
  // Nothing was stored for a purpose that is off.
  const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM newsletter").first<{ n: number }>();
  expect(rows?.n).toBe(0);
});

test("requests without a session, and malformed ones, are refused as problems", async () => {
  expect((await call("/account")).status).toBe(401);
  expect((await call("/sign-in", { body: { user: "Not A Slug" } })).status).toBe(400);
  const token = await signIn("bob");
  expect((await call("/nowhere", { token })).status).toBe(404);
  const refused = await call("/prompts/consent", {
    token,
    body: { purpose: "shop/newsletter", granted: true },
  });
  // Not published yet: there is nothing to consent to.
  expect(refused.status).toBe(409);
  expect((await call("/team/notes", { token })).status).toBe(403);
});

test("the endpoints for core refuse a caller that is not core", async () => {
  // The app's public keys are public.
  const jwks = await call("/consentedge/.well-known/jwks.json");
  expect(jwks.status).toBe(200);
  expect(jwks.body["keys"]).toEqual([
    expect.objectContaining({ kty: "OKP", crv: "Ed25519", alg: "EdDSA" }),
  ]);
  expect(JSON.stringify(jwks.body)).not.toContain('"d"');

  // Everything else needs core's signature; without one nothing happens.
  for (const path of ["/webhooks", "/export", "/erase"]) {
    const response = await exports.default.fetch(
      new Request(`${ORIGIN}/consentedge${path}`, {
        method: "POST",
        headers: { "consentedge-protocol": "0", "content-type": "application/json" },
        body: JSON.stringify({ request: "r1", subject: "person:shop/alice" }),
      }),
    );
    expect(response.status, path).toBe(401);
  }
});

test("the privacy-centre link carries a fresh identity token in its fragment", async () => {
  const token = await signIn("carol");
  const { status, body } = await call("/privacy-centre", { token });
  expect(status).toBe(200);
  const url = new URL(String(body["url"]));
  expect(`${url.origin}${url.pathname}`).toBe("https://consent.example.com/user/");
  const [, payload] = url.hash.replace("#token=", "").split(".");
  const claims = JSON.parse(atob((payload ?? "").replaceAll("-", "+").replaceAll("_", "/"))) as {
    exp: number;
    iat: number;
  };
  expect(claims).toMatchObject({
    iss: "shop",
    aud: "https://consent.example.com",
    sub: "person:shop/carol",
    sbj: "person:shop/carol",
    auth: ["consent.manage", "privacy.manage", "data.request", "terms.accept"],
  });
  expect(claims.exp - claims.iat).toBeLessThanOrEqual(300);
});

test("the scheduled run finishes while core is unreachable", async () => {
  const ctx = createExecutionContext();
  await worker.scheduled?.(
    { cron: "*/5 * * * *", scheduledTime: Date.now() } as ScheduledController,
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  const status = await call("/");
  expect(status.body).toMatchObject({
    name: "consentedge-example-app",
    app: "shop",
    consentedge: { manifest: null, reconciledAt: null },
  });
});
