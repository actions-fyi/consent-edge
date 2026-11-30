/**
 * The dashboards as core serves them: static files under their own paths, with their security
 * headers. The APIs they talk to are tested in `admin.test.ts` and `user.test.ts`.
 */
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { DASHBOARD_CSP } from "../src/routes/dashboards.ts";
import { call, callAdmin, clearRecords } from "./support/harness.ts";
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
