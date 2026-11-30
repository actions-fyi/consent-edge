import { expect, test } from "vitest";
import { adminApi } from "../src/admin/api.ts";
import { ApiError, attachmentName, createClient, withQuery } from "../src/shared/api/client.ts";
import { openSession, userApi } from "../src/user/api.ts";

/** A `fetch` that records what it was asked and answers from a list. */
function recorder(...answers: Response[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const send: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    const next = answers.shift();
    if (!next) throw new TypeError("network down");
    return next;
  };
  return { calls, send };
}

const headersOf = (init: RequestInit): Record<string, string> =>
  init.headers as Record<string, string>;

test("query strings leave out what is empty", () => {
  expect(withQuery("/events", { app: "shop", subject: "", type: undefined, cursor: null })).toBe(
    "/events?app=shop",
  );
  expect(withQuery("/requests", { open: true, overdue: false, limit: 25 })).toBe(
    "/requests?open=1&limit=25",
  );
  expect(withQuery("/setup")).toBe("/setup");
});

test("requests stay on core's origin and carry the session's headers", async () => {
  const { calls, send } = recorder(Response.json({ ok: true }));
  const client = createClient({
    base: "/user/api",
    headers: () => ({ authorization: "Bearer session" }),
    fetch: send,
  });
  expect(await client.post("/choices", { purpose: "shop/newsletter", granted: false })).toEqual({
    ok: true,
  });
  expect(calls[0]?.url).toBe("/user/api/choices");
  expect(calls[0]?.init.method).toBe("POST");
  expect(calls[0]?.init.credentials).toBe("same-origin");
  expect(headersOf(calls[0]?.init ?? {})["authorization"]).toBe("Bearer session");
  expect(calls[0]?.init.body).toBe('{"purpose":"shop/newsletter","granted":false}');
});

test("a refusal becomes an error with core's problem document", async () => {
  const problem = {
    type: "urn:consentedge:problem:forbidden",
    title: "Not permitted",
    status: 403,
    code: "not_privacy_contact",
  };
  const { send } = recorder(
    new Response(JSON.stringify(problem), {
      status: 403,
      headers: { "content-type": "application/problem+json" },
    }),
  );
  const error = await createClient({ base: "/admin/api", fetch: send })
    .post("/policy-versions/x/approve")
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).status).toBe(403);
  expect((error as ApiError).code).toBe("not_privacy_contact");
});

test("an answer that is no problem document, and no answer at all", async () => {
  const { send } = recorder(new Response("<html>bad gateway</html>", { status: 502 }));
  const client = createClient({ base: "/admin/api", fetch: send });
  const first = (await client.get("/setup").catch((caught: unknown) => caught)) as ApiError;
  expect([first.status, first.problem, first.code]).toEqual([502, null, null]);
  const second = (await client.get("/setup").catch((caught: unknown) => caught)) as ApiError;
  expect(second.status).toBe(0);
});

test("a deletion answers nothing; a download carries its file name", async () => {
  const { send } = recorder(
    new Response(null, { status: 204 }),
    new Response('{"subject":"person:shop/ada"}', {
      headers: { "content-disposition": 'attachment; filename="consentedge-records.json"' },
    }),
  );
  const api = adminApi(createClient({ base: "/admin/api", fetch: send }));
  await expect(api.deleteApp("shop")).resolves.toBeUndefined();
  const file = await api.exportSubject("person:shop/ada");
  expect(file.filename).toBe("consentedge-records.json");
  expect(await file.blob.text()).toBe('{"subject":"person:shop/ada"}');
  expect(attachmentName('attachment; filename="../../etc/passwd"')).toBeNull();
  expect(attachmentName(null)).toBeNull();
});

test("IDs are encoded into paths", async () => {
  const { calls, send } = recorder(
    Response.json({ version: {} }),
    Response.json({ id: "x" }),
    new Response(null, { status: 204 }),
    Response.json({ request: {} }),
  );
  const admin = adminApi(createClient({ base: "/admin/api", fetch: send }));
  await admin.version("shop", 3);
  await admin.proof("shop", "sha256:ab/c");
  await admin.deleteFinding("sha256:ff");
  await userApi(createClient({ base: "/user/api", fetch: send })).request("req/1");
  expect(calls.map((call) => call.url)).toEqual([
    "/admin/api/apps/shop/policy/versions/3",
    "/admin/api/apps/shop/consents/sha256%3Aab%2Fc",
    "/admin/api/findings/sha256%3Aff",
    "/user/api/requests/req%2F1",
  ]);
});

test("the admin API sends what core's routes take", async () => {
  const { calls, send } = recorder(
    Response.json({ status: "created", version: { number: 2 } }),
    Response.json({ version: { number: 2 } }),
    Response.json({ version: { number: 2 } }),
    Response.json({ ok: true }),
    Response.json({ findings: [] }),
  );
  const admin = adminApi(createClient({ base: "/admin/api", fetch: send }));
  await admin.author("shop", "text");
  await admin.approve("shop", 2, { variables: { "controller.name": "Acme" } });
  await admin.reject("shop", 2);
  await admin.preview("shop", 2, { country: "DE" });
  await admin.findings({ app: "", kind: "cookie", decision: "unknown" });
  expect(calls.map((call) => `${call.init.method} ${call.url}`)).toEqual([
    "POST /admin/api/apps/shop/policy/authored",
    "POST /admin/api/apps/shop/policy/versions/2/approve",
    "POST /admin/api/apps/shop/policy/versions/2/reject",
    "GET /admin/api/apps/shop/policy/versions/2/preview?country=DE",
    "GET /admin/api/findings?kind=cookie&decision=unknown",
  ]);
  expect(calls[0]?.init.body).toBe('{"content":"text"}');
  expect(calls[1]?.init.body).toBe('{"variables":{"controller.name":"Acme"}}');
  // Core's body for a rejection is strict: an empty object, not nothing.
  expect(calls[2]?.init.body).toBe("{}");
});

test("the portal sends a consent with its proof, and a withdrawal without one", async () => {
  const { calls, send } = recorder(Response.json({ id: "a" }), Response.json({ id: "b" }));
  const user = userApi(createClient({ base: "/user/api", fetch: send }));
  const proof = { v: 0, surface: "portal" } as never;
  await user.grant(["newsletter"], proof);
  await user.withdraw(["newsletter"]);
  expect(calls.map((call) => `${call.init.method} ${call.url}`)).toEqual([
    "POST /user/api/consents",
    "POST /user/api/withdrawals",
  ]);
  expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
    declarations: ["newsletter"],
    proof: { v: 0, surface: "portal" },
  });
  expect(calls[1]?.init.body).toBe('{"declarations":["newsletter"]}');
});

test("the identity token is sent once, as the bearer of the session request", async () => {
  const { calls, send } = recorder(Response.json({ token: "session", expiresAt: "x" }));
  expect((await openSession("identity.token.here", send)).token).toBe("session");
  expect(calls).toHaveLength(1);
  expect(calls[0]?.url).toBe("/user/api/session");
  expect(headersOf(calls[0]?.init ?? {})["authorization"]).toBe("Bearer identity.token.here");
});
