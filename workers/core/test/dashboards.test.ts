/**
 * The dashboards as core serves them, and the parts of the two APIs that exist for them: what a
 * reviewer compares a policy version with, and the refusal of a consent that would not count.
 */
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import type { PolicyVersionDetail } from "../src/admin/types.ts";
import { createApp } from "../src/app.ts";
import { DASHBOARD_CSP } from "../src/routes/dashboards.ts";
import type { ChoicesView } from "../src/user/types.ts";
import {
  call,
  callAdmin,
  callUser,
  clearRecords,
  identityToken,
  type Identity,
} from "./support/harness.ts";
import {
  registerFullApp,
  release,
  setUp,
  submission,
  submit,
  type Declared,
} from "./support/policy.ts";

const APP = "app-admin";
const U1: Identity = { app: APP, user: "u1" };
const DECLARED: Declared[] = [
  { name: "newsletter", instrument: "consent", text: "We send news." },
  { name: "account", instrument: "contract", text: "We run your account." },
];

/** Calls a configured copy of the app, with the real bindings. */
async function fetchWith(
  variables: Partial<Env>,
  url: string,
  init?: RequestInit,
): Promise<Response> {
  return createApp().fetch(
    new Request(url, init),
    { ...env, ...variables },
    createExecutionContext(),
  );
}

/** Opens a user session on an app with a clock of its own. */
async function sessionAt(app: ReturnType<typeof createApp>, identity: Identity): Promise<string> {
  const response = await app.fetch(
    new Request("https://core.example/user/api/session", {
      method: "POST",
      headers: { authorization: `Bearer ${await identityToken(identity)}` },
    }),
    env,
    createExecutionContext(),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { token: string }).token;
}

beforeEach(async () => {
  await clearRecords();
});

// --- Static files ------------------------------------------------------------------------------

test("each dashboard is served under its own path, with its own files", async () => {
  for (const tree of ["admin", "user"]) {
    const page = await call(`/${tree}/`, { protocol: null });
    expect(page.status, tree).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    const html = await page.text();
    const script = new RegExp(`src="(/${tree}/assets/[^"]+\\.js)"`).exec(html)?.[1];
    expect(script, tree).toBeDefined();
    // Everything the page loads is its own: no other origin, no inline script.
    expect(html).not.toMatch(/(src|href)="(https?:)?\/\//);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>\s*\S/);
    const built = await call(script ?? "", { protocol: null });
    expect(built.status).toBe(200);
    expect(built.headers.get("content-type")).toContain("javascript");
    expect(built.headers.get("cache-control")).toContain("immutable");
    await built.arrayBuffer();
  }
});

test("the pages forbid third-party content and keep the URL to themselves", async () => {
  const page = await call("/user/", { protocol: null });
  expect(page.headers.get("content-security-policy")).toBe(DASHBOARD_CSP);
  expect(DASHBOARD_CSP).toContain("default-src 'none'");
  expect(DASHBOARD_CSP).toContain("script-src 'self'");
  expect(DASHBOARD_CSP).toContain("connect-src 'self'");
  expect(DASHBOARD_CSP).not.toMatch(/https?:|\*|unsafe-eval/);
  // The user dashboard is opened with a token in the fragment: no referrer leaves the page.
  expect(page.headers.get("referrer-policy")).toBe("no-referrer");
  expect(page.headers.get("x-content-type-options")).toBe("nosniff");
  expect(page.headers.get("x-frame-options")).toBe("DENY");
  expect(page.headers.get("cache-control")).toBe("no-cache, must-revalidate");
  expect(page.headers.get("set-cookie")).toBeNull();
  await page.text();
});

test("every view of a dashboard answers its entry page", async () => {
  const entry = await (await call("/admin/", { protocol: null })).text();
  for (const path of ["/admin/policy", "/admin/policy/sha256%3Aabc", "/admin/apps/new"]) {
    const page = await call(path, { protocol: null });
    expect(page.status, path).toBe(200);
    expect(await page.text()).toBe(entry);
  }
  const user = await call("/user/documents/terms", { protocol: null });
  expect(await user.text()).toContain("/user/assets/");
});

test("the bare paths redirect to the dashboards", async () => {
  for (const tree of ["admin", "user"]) {
    const response = await fetchWith({}, `https://core.example/${tree}`, { redirect: "manual" });
    expect([response.status, response.headers.get("location")]).toEqual([308, `/${tree}/`]);
  }
});

test("a file that is not there, another method and unknown API paths are not pages", async () => {
  const missing = await call("/admin/assets/nothing.js", { protocol: null });
  expect(missing.status).toBe(404);
  expect(missing.headers.get("content-type")).toContain("application/problem+json");
  await missing.text();
  const posted = await call("/user/", { method: "POST", protocol: null });
  expect(posted.status).toBe(404);
  await posted.text();
  const api = await callAdmin("/no-such-endpoint");
  expect(api.status).toBe(404);
  expect(api.response.headers.get("content-type")).toContain("application/problem+json");
  const userApi = await call("/user/api/no-such-endpoint", { protocol: null });
  expect(userApi.status).toBe(401);
  await userApi.text();
});

test("with an admin hostname, the admin dashboard exists on that hostname only", async () => {
  const variables = { ADMIN_HOSTNAME: "admin.example" };
  const elsewhere = await fetchWith(variables, "https://core.example/admin/");
  expect(elsewhere.status).toBe(404);
  await elsewhere.text();
  const file = await fetchWith(variables, "https://core.example/admin/policy");
  expect(file.status).toBe(404);
  await file.text();
  const there = await fetchWith(variables, "https://admin.example/admin/");
  expect(there.status).toBe(200);
  await there.text();
  // The user dashboard is public.
  const user = await fetchWith(variables, "https://core.example/user/");
  expect(user.status).toBe(200);
  await user.text();
});

// --- What a reviewer compares with ---------------------------------------------------------------

test("a policy version comes with the version it replaces and the reasons for its tier", async () => {
  await setUp();
  await registerFullApp(APP);
  const first = await release(APP, await submission(APP, DECLARED, "additive"));
  const firstNotice = first.policyVersions.find((v) => v.version.document === "privacy_notice");
  const initial = await callAdmin<{ policyVersion: PolicyVersionDetail }>(
    `/policy-versions/${encodeURIComponent(firstNotice?.id ?? "")}`,
  );
  // A first version replaces nothing; every purpose is new.
  expect(initial.body.policyVersion.previous).toBeNull();
  expect(initial.body.policyVersion.reasons.map((reason) => reason.code)).toEqual([
    "purpose_added",
    "purpose_added",
  ]);

  const changed: Declared[] = [
    { name: "newsletter", instrument: "consent", text: "We send news and offers." },
    { name: "account", instrument: "contract", text: "We run your account." },
  ];
  const second = await submit(
    APP,
    await submission(APP, changed, "editorial", { commit: "aa11bb2" }),
  );
  expect(second.status).toBe(201);
  const pending = second.body.policyVersions.find((v) => v.version.document === "privacy_notice");
  const detail = await callAdmin<{ policyVersion: PolicyVersionDetail }>(
    `/policy-versions/${encodeURIComponent(pending?.id ?? "")}`,
  );
  const version = detail.body.policyVersion;
  expect(version.state).toBe("pending");
  expect(version.previous?.id).toBe(firstNotice?.id);
  expect(version.previous?.publishedAt).not.toBeNull();
  expect(version.previous?.sections.map((section) => section.text)).toContain("We send news.");
  expect(version.sections.map((section) => section.text)).toContain("We send news and offers.");
  expect(version.reasons).toEqual([
    { tier: "editorial", code: "section_text_changed", purpose: `${APP}/newsletter` },
  ]);
});

// --- A consent that would not count --------------------------------------------------------------

test("a consent right after a withdrawal is refused with the time from which it counts", async () => {
  await setUp();
  await registerFullApp(APP);
  await release(APP, await submission(APP, DECLARED, "additive"));
  await callAdmin("/purposes", {
    method: "PUT",
    body: { purpose: `${APP}/newsletter`, enabled: true },
  });

  let clock = Date.now();
  const app = createApp({ now: () => clock });
  const session = await sessionAt(app, U1);
  const choose = async (
    granted: boolean,
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    const response = await app.fetch(
      new Request("https://core.example/user/api/choices", {
        method: "POST",
        headers: { authorization: `Bearer ${session}`, "content-type": "application/json" },
        body: JSON.stringify({ purpose: `${APP}/newsletter`, granted }),
      }),
      env,
      createExecutionContext(),
    );
    return { status: response.status, body: await response.json() };
  };
  const state = async (): Promise<string | undefined> => {
    const { body } = await callUser<ChoicesView>("/choices", session);
    return body.purposes.find((purpose) => purpose.purpose === `${APP}/newsletter`)?.grant?.state;
  };

  expect((await choose(true)).status).toBe(201);
  // Withdrawing right after granting works at once.
  clock += 1000;
  expect((await choose(false)).status).toBe(201);
  expect(await state()).toBe("withdrawn");
  const withdrawnAt = clock;

  // Within the skew window (5 minutes) the withdrawal would win: nothing is recorded.
  clock += 60_000;
  const refused = await choose(true);
  expect([refused.status, refused.body["code"]]).toEqual([409, "withdrawn_recently"]);
  expect(Date.parse(String(refused.body["retryAt"]))).toBe(withdrawnAt + 300_000 + 1);
  expect(await state()).toBe("withdrawn");
  const { body: records } = await callUser<{ events: { type: string }[] }>("/records", session);
  expect(records.events.map((event) => event.type).toSorted()).toEqual(["granted", "withdrawn"]);

  // Withdrawing again is never refused.
  expect((await choose(false)).status).toBe(201);

  // From the named moment on, a consent counts.
  clock = Date.parse(String(refused.body["retryAt"])) + 61_000;
  expect((await choose(true)).status).toBe(201);
  expect(await state()).toBe("granted");
});
