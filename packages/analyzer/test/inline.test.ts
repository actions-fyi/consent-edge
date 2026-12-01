/**
 * Small projects written in the test, one for each thing the analysis has to follow or find.
 */
import { entryKey, isRequestEntry, routeMap } from "@consentedge/schema";
import { expect, test } from "vitest";
import { analyzed, edgesOf, nodeOf, project, type Analyzed } from "./helpers.ts";

/** A project whose fetch handler has the given body, and optionally more modules. */
async function handler(body: string, more: Record<string, string> = {}): Promise<Analyzed> {
  const root = await project({
    "src/index.ts": `
import * as sdk from "@consentedge/sdk";
import { asParty, combine, declaration, field, kv, label, open, outbound, queue, r2, readBody,
  readCookie, readHeader, readParam, readQuery, respond, table, text, withConsentedge } from "@consentedge/sdk";

export const users = table("DB", "users", {
  subject: { column: "id", kind: "person" },
  columns: { id: text("account", "not null"), email: text("account"), day: text("newsletter") },
});
export const previews = kv("CACHE", { declaration: "newsletter", prefix: "preview:", subject: "person" });
export const files = r2("FILES", { declaration: "account", prefix: "avatar/", subject: "person" });
export const jobs = queue("JOBS", { declaration: "newsletter" });
export const digest = declaration("newsletter")((email: string) => email.length);

export default withConsentedge(() => ({}), {
  async fetch(request: Request, env: Record<string, any>, ctx: unknown) {
    ${body}
  },
});
`,
    ...more,
  });
  return analyzed(root);
}

function codes(result: Analyzed): string[] {
  return result.issues.map((issue) => `${issue.code} ${issue.node ?? issue.entry}`);
}

const at = "src/index.ts#fetch";

// ---------------------------------------------------------------------------------------------
// Inputs through the SDK
// ---------------------------------------------------------------------------------------------

test("each request input has its source, its field and its declaration", async () => {
  const result = await handler(`
    readBody("account", {});
    readQuery("account", "q");
    readHeader("account", "x-ref");
    readCookie("account", "session");
    readParam("account", "id", new URL(request.url).pathname.split("/")[1]);
    return respond("ok");
  `);
  expect(result.issues).toEqual([]);
  expect(
    result.graph.nodes.map((node) =>
      node.kind === "input" ? [node.id, node.source, node.name] : [],
    ),
  ).toEqual([
    [`${at}:body:account`, "body", undefined],
    [`${at}:cookies:session:account`, "cookies", "session"],
    [`${at}:headers:x-ref:account`, "headers", "x-ref"],
    [`${at}:params:id:account`, "params", "id"],
    [`${at}:query:q:account`, "query", "q"],
  ]);
});

test("the value the router took from the URL may be handed to readParam", async () => {
  const root = await project({
    "src/index.ts": `
import { readParam, respond } from "@consentedge/sdk";
import { Hono } from "hono";
const app = new Hono();
app.get("/items/:id", (c) => respond(readParam("account", "id", c.req.param("id"))));
export default app;
`,
  });
  const result = await analyzed(root);
  expect(result.issues).toEqual([]);
  expect(result.graph.entries).toEqual([
    {
      kind: "api",
      method: "GET",
      path: "/items/:id",
      inputs: ["src/index.ts#app.get(/items/:id):params:id:account"],
      runs: [],
    },
  ]);
});

test("two reads with the same place and key are two nodes, numbered in source order", async () => {
  const result = await handler(`
    const a = readQuery("account", "q");
    const b = readQuery("account", "q");
    return respond(combine([b]));
  `);
  expect(edgesOf(result.graph)).toEqual([
    `${at}:combine -> ${at}:respond`,
    `${at}:query:q:account#2 -> ${at}:combine`,
  ]);
  expect(result.graph.nodes.map((node) => node.id)).toContain(`${at}:query:q:account`);
});

test("stores: reads carry the declaration and its reach, writes are outputs", async () => {
  const result = await handler(`
    const preview = await previews.get("u1");
    const avatar = await files.get("u1");
    await previews.put("u1", preview);
    await files.put("u1", avatar);
    await users.update({ id: "u1" }, { day: field(preview, "day") });
    return respond("ok");
  `);
  expect(result.issues).toEqual([]);
  // newsletter depends on account, so a preview may carry both.
  expect(nodeOf(result.graph, `${at}:get:kv:CACHE/preview:`).labels).toEqual([
    "account",
    "newsletter",
  ]);
  expect(nodeOf(result.graph, `${at}:get:r2:FILES/avatar/`).labels).toEqual(["account"]);
  expect(nodeOf(result.graph, `${at}:put:kv:CACHE/preview:`)).toMatchObject({
    kind: "output",
    sink: "store",
    target: "kv:CACHE/preview:",
  });
  expect(edgesOf(result.graph)).toEqual([
    `${at}:field:day -> ${at}:update:d1:DB.users.day`,
    `${at}:get:kv:CACHE/preview: -> ${at}:field:day`,
    `${at}:get:kv:CACHE/preview: -> ${at}:put:kv:CACHE/preview:`,
    `${at}:get:r2:FILES/avatar/ -> ${at}:put:r2:FILES/avatar/`,
  ]);
});

test("a table write whose values are not written out goes to every column", async () => {
  const result = await handler(`
    const row = await users.first(["id"], {});
    await users.insert(row);
    return respond("ok");
  `);
  expect(edgesOf(result.graph)).toEqual([
    `${at}:first:d1:DB.users(id) -> ${at}:insert:d1:DB.users.day`,
    `${at}:first:d1:DB.users(id) -> ${at}:insert:d1:DB.users.email`,
    `${at}:first:d1:DB.users(id) -> ${at}:insert:d1:DB.users.id`,
  ]);
});

test("a table read without written-out columns reads every column", async () => {
  const result = await handler(`
    const columns = ["id"] as const;
    return respond(await users.select(columns));
  `);
  expect(nodeOf(result.graph, `${at}:select:d1:DB.users(*)`).labels).toEqual([
    "account",
    "newsletter",
  ]);
});

test("a store whose definition is not literal leaves its data without a label", async () => {
  const root = await project({
    "src/index.ts": `
import { kv, respond, withConsentedge } from "@consentedge/sdk";
const NAME = ["news", "letter"].join("");
const cache = kv("CACHE", { declaration: NAME, prefix: "p:", subject: null });
export default withConsentedge(() => ({}), { fetch: async () => respond(await cache.get("k")) });
`,
  });
  const result = await analyzed(root);
  expect(codes(result)).toEqual([
    "unlabelled src/index.ts#fetch:get:kv:CACHE/p:",
    "unlabelled src/index.ts#fetch:respond",
  ]);
  expect(result.locations["src/index.ts#fetch:get:kv:CACHE/p:"]?.note).toBe(
    "The store's definition is not literal",
  );
});

// ---------------------------------------------------------------------------------------------
// Following calls
// ---------------------------------------------------------------------------------------------

test("a value is followed through a helper, a closure and a callback", async () => {
  const result = await handler(`
    const rows = await users.select(["email"], {});
    const send = (email: unknown) => jobs.send(email);
    function each(list: unknown[], fn: (item: unknown) => unknown) { return list.map(fn); }
    await Promise.all(each(rows, (row) => send(field(row, "email"))));
    return respond("ok");
  `);
  expect(result.issues).toEqual([]);
  expect(edgesOf(result.graph)).toEqual([
    `${at}.each():field:email -> ${at}.send:send:queue:JOBS`,
    `${at}:select:d1:DB.users(email) -> ${at}.each():field:email`,
  ]);
});

test("values of two call sites of one helper are kept apart", async () => {
  const result = await handler(`
    const same = <T>(value: T): T => value;
    const q = same(readQuery("account", "q"));
    const day = same(readQuery("newsletter", "day"));
    await users.update({}, { email: q });
    return respond(combine([day]));
  `);
  expect(edgesOf(result.graph)).toEqual([
    `${at}:combine -> ${at}:respond`,
    `${at}:query:day:newsletter -> ${at}:combine`,
    `${at}:query:q:account -> ${at}:update:d1:DB.users.email`,
  ]);
});

test("members of an object and destructuring keep values apart", async () => {
  const result = await handler(`
    const input = { q: readQuery("account", "q"), day: readQuery("newsletter", "day") };
    const { day } = input;
    await users.update({}, { email: input.q, day });
    return respond("ok");
  `);
  expect(edgesOf(result.graph)).toEqual([
    `${at}:query:day:newsletter -> ${at}:update:d1:DB.users.day`,
    `${at}:query:q:account -> ${at}:update:d1:DB.users.email`,
  ]);
});

test("a function handed over as a parameter is followed", async () => {
  const result = await handler(`
    async function withRetry<T>(run: () => Promise<T>): Promise<T> { return run(); }
    return respond(await withRetry(() => users.first(["email"], {})));
  `);
  expect(result.issues).toEqual([]);
  expect(edgesOf(result.graph)).toEqual([
    `${at}.withRetry():first:d1:DB.users(email) -> ${at}:respond`,
  ]);
});

test("members of a class are followed, private ones too", async () => {
  const result = await handler(`
    class Repo {
      #read() { return users.first(["email"], {}); }
      static make() { return new Repo(); }
      load = async () => this.#read();
      async show() { return respond(await this.load()); }
    }
    return Repo.make().show();
  `);
  expect(result.issues).toEqual([]);
  expect(edgesOf(result.graph)).toEqual([
    `${at}.Repo.#read:first:d1:DB.users(email) -> ${at}.Repo.show:respond`,
  ]);
});

test("asParty runs its function: what it reads and writes is found", async () => {
  const result = await handler(`
    const row = await asParty("u1", () => users.first(["email"], {}));
    return respond(await digest(row));
  `);
  expect(edgesOf(result.graph)).toEqual([
    `src/index.ts#digest:step:newsletter -> ${at}:respond`,
    `${at}.asParty(u1):first:d1:DB.users(email) -> src/index.ts#digest:step:newsletter`,
  ]);
});

test("recursion ends", async () => {
  const result = await handler(`
    function walk(value: unknown, depth: number): unknown {
      return depth === 0 ? value : walk(combine([value]), depth - 1);
    }
    return respond(walk(readQuery("account", "q"), 3));
  `);
  expect(result.issues).toEqual([]);
  expect(nodeOf(result.graph, `${at}:respond`).labels).toEqual(["account"]);
});

test("a value assigned in a loop reaches a use earlier in the loop", async () => {
  const result = await handler(`
    let last: unknown;
    for (const name of ["a", "b"]) {
      if (last) await jobs.send(last);
      last = readQuery("newsletter", "day");
    }
    return respond("ok");
  `);
  expect(edgesOf(result.graph)).toEqual([`${at}:query:day:newsletter -> ${at}:send:queue:JOBS`]);
});

test("a queue message is the handler's parameter, also in a function of another module", async () => {
  const result = await handler(`return respond("ok");`, {
    "src/consumer.ts": `
import { withConsentedge } from "@consentedge/sdk";
import { digest, jobs, previews } from "./index.ts";
async function handle(draft: unknown) { await previews.put("u1", await digest(draft)); }
export const worker = withConsentedge(() => ({}), {
  async queue(batch: { messages: unknown[] }) {
    for (const message of batch.messages) await jobs.receive(message, handle);
  },
});
`,
  });
  expect(result.issues).toEqual([]);
  expect(edgesOf(result.graph)).toEqual([
    "src/consumer.ts#queue:receive:queue:JOBS -> src/index.ts#digest:step:newsletter",
    "src/index.ts#digest:step:newsletter -> src/consumer.ts#handle:put:kv:CACHE/preview:",
  ]);
  expect(result.graph.entries.filter((entry) => !isRequestEntry(entry))).toEqual([
    {
      kind: "queue",
      at: "src/consumer.ts#<module>",
      inputs: ["src/consumer.ts#queue:receive:queue:JOBS"],
      runs: [],
    },
  ]);
});

// ---------------------------------------------------------------------------------------------
// Reads around the SDK
// ---------------------------------------------------------------------------------------------

test.each([
  ["await request.json()", "raw:body", "body"],
  ["await request.text()", "raw:body", "body"],
  ["await request.clone().formData()", "raw:body", "body"],
  ["request.headers.get('cookie')", "raw:headers", "headers"],
  ["new URL(request.url).searchParams.get('q')", "raw:query", "query"],
  ["env.DB", "raw:store:env:DB", "store"],
  ["env['KV'].get('k')", "raw:store:env:KV", "store"],
])("%s is an input read around the SDK", async (expression, key, source) => {
  const result = await handler(`return Response.json(${expression});`);
  // The response the handler builds by itself is an output, and it has no label either.
  expect(codes(result)).toEqual([
    `unlabelled ${at}:${key}`,
    `input_around_sdk ${at}:${key}`,
    `unlabelled ${at}:response`,
  ]);
  expect(nodeOf(result.graph, `${at}:${key}`)).toMatchObject({ kind: "input", source, sdk: false });
  expect(result.graph.entries[0]?.inputs).toEqual([`${at}:${key}`]);
});

test("reading the path and the method of the request is no input", async () => {
  const result = await handler(`
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") return new Response("ok");
    return respond("ok");
  `);
  expect(result.graph.nodes).toEqual([]);
  expect(result.issues).toEqual([]);
});

test("the request handed to a helper is followed; handed to a library it is a read", async () => {
  const followed = await handler(`
    const read = (incoming: Request) => incoming.json();
    return Response.json(await read(request));
  `);
  expect(codes(followed)).toEqual([
    `unlabelled ${at}.read:raw:body`,
    `input_around_sdk ${at}.read:raw:body`,
    `unlabelled ${at}:response`,
  ]);
  const library = await handler(`return Response.json(await parseMultipart(request));`);
  expect(codes(library)).toEqual([
    `unlabelled ${at}:raw:headers:parseMultipart`,
    `input_around_sdk ${at}:raw:headers:parseMultipart`,
    `unlabelled ${at}:response`,
  ]);
});

test("a raw read that flows on drops no label, and what it reaches is unlabelled too", async () => {
  const result = await handler(`
    const body = await request.json();
    await jobs.send(body);
    return respond("ok");
  `);
  // The queue's own declaration labels the output; the input stays the failure.
  expect(codes(result)).toEqual([`unlabelled ${at}:raw:body`, `input_around_sdk ${at}:raw:body`]);
  expect(edgesOf(result.graph)).toEqual([`${at}:raw:body -> ${at}:send:queue:JOBS`]);
});

test("the body of a queue message read from the batch is a read around the SDK", async () => {
  const root = await project({
    "src/index.ts": `
import { withConsentedge } from "@consentedge/sdk";
export default withConsentedge(() => ({}), {
  fetch: () => new Response("ok"),
  async queue(batch: { messages: { body: unknown }[] }) {
    for (const message of batch.messages) JSON.stringify(message.body);
  },
});
`,
  });
  const result = await analyzed(root);
  expect(codes(result)).toEqual([
    "unlabelled src/index.ts#queue:raw:store:queue-message",
    "input_around_sdk src/index.ts#queue:raw:store:queue-message",
  ]);
});

test("the global fetch through globalThis is found too; a fetch of the project is not one", async () => {
  const bare = await handler(`return globalThis.fetch("https://api.example/x");`);
  expect(codes(bare)).toContain(`input_around_sdk ${at}:raw:external:api.example`);
  const own = await handler(`
    const fetch = (url: string) => url.length;
    return Response.json(fetch("https://api.example/x"));
  `);
  expect(own.graph.nodes).toEqual([]);
});

test("the setup only configures the SDK; the callbacks the SDK calls are followed", async () => {
  const setup = async (options: string): Promise<Analyzed> =>
    analyzed(
      await project({
        "src/index.ts": `
import { currentParty, respond, withConsentedge } from "@consentedge/sdk";
export default withConsentedge(
  (env: Record<string, any>) => ({
    db: env.DB,
    ${options}
  }),
  { fetch: () => respond({ user: currentParty()?.subject }) },
);
`,
      }),
    );

  // The session callback reads the request and the database by itself, for no declaration.
  const bare = await setup(`
    session: (request: Request) => { env.DB.prepare("SELECT 1"); return request.headers.get("cookie"); },
  `);
  expect(bare.problems).toEqual([]);
  // Handing a binding to the SDK in the setup is no read: only the callback's reads are found.
  expect(
    bare.graph.nodes.map((node) => [node.kind, node.kind === "input" && node.source, node.labels]),
  ).toEqual([
    ["input", "headers", []],
    ["input", "store", []],
  ]);
  expect(bare.issues.map((issue) => issue.code)).toContain("unlabelled");

  // With the declaration the app keeps identities under, the reads belong to it, the party's
  // IDs are its data, and every route processes it.
  const named = await setup(`
    identity: "account",
    session: (request: Request) => { env.DB.prepare("SELECT 1"); return request.headers.get("cookie"); },
    organisationOf: (user: string) => { env.DB.prepare("SELECT 2"); return null; },
  `);
  expect(named.problems).toEqual([]);
  expect(named.issues).toEqual([]);
  expect(named.graph.nodes.every((node) => node.labels.join() === "account")).toBe(true);
  // The cookie header, the database in each of the two callbacks, and the party's IDs.
  expect(
    named.graph.nodes.map((node) => (node.kind === "input" ? node.source : node.kind)).toSorted(),
  ).toEqual(["cookies", "headers", "store", "store"]);
  const map = await routeMap(named.graph);
  expect(map.routes.map((route) => [route.path, route.declarations])).toEqual([
    ["/*", ["account"]],
  ]);
});

// ---------------------------------------------------------------------------------------------
// Calls that cannot be followed
// ---------------------------------------------------------------------------------------------

test("a function that is a parameter nobody bound cannot be followed", async () => {
  const result = await handler(`
    interface Deps { store(value: unknown): Promise<void> }
    async function save(deps: Deps, value: unknown) { await deps.store(value); }
    await save(ctx as Deps, readQuery("account", "q"));
    return respond("ok");
  `);
  expect(codes(result)).toEqual([
    `unlabelled ${at}.save:dynamic:deps.store`,
    `label_dropped ${at}.save:dynamic:deps.store`,
  ]);
  expect(result.locations[`${at}.save:dynamic:deps.store`]?.note).toBe(
    "The member called is not a known function",
  );
});

test("calls into libraries and globals are no failure: the result carries what went in", async () => {
  const result = await handler(`
    const q = readQuery("account", "q");
    const copy = structuredClone(JSON.parse(JSON.stringify(q)));
    return respond(combine([String(copy).trim()]));
  `);
  expect(result.issues).toEqual([]);
  expect(edgesOf(result.graph)).toEqual([
    `${at}:combine -> ${at}:respond`,
    `${at}:query:q:account -> ${at}:combine`,
  ]);
});

test("declaration applied to something that is no function is reported", async () => {
  const result = await handler(`
    const run = declaration("newsletter")(ctx as () => void);
    return respond("ok");
  `);
  expect(codes(result)).toEqual([`unlabelled ${at}:dynamic:declaration("newsletter")`]);
});

test("open and label outside declaration code add no step", async () => {
  const result = await handler(`return respond(combine([open(readQuery("account", "q"))]));`);
  expect(result.issues).toEqual([]);
  expect(result.graph.nodes.filter((node) => node.id.includes(":step:"))).toEqual([]);
});

test("outbound outside declaration code has no label", async () => {
  const result = await handler(`return Response.json(await outbound("https://api.example/x"));`);
  expect(codes(result)).toEqual([
    `unlabelled ${at}:external:api.example`,
    `unlabelled ${at}:outbound:api.example`,
    `unlabelled ${at}:response`,
  ]);
});

test("a namespace import of the SDK is not read: only named imports are", async () => {
  const result = await handler(`return sdk.respond(sdk.readQuery("account", "q"));`);
  expect(result.graph.nodes).toEqual([]);
});

// ---------------------------------------------------------------------------------------------
// Routers and entries
// ---------------------------------------------------------------------------------------------

async function routes(body: string): Promise<Analyzed> {
  const root = await project({
    "src/index.ts": `
import { declaration, readQuery, respond, withConsentedge } from "@consentedge/sdk";
import { Hono } from "hono";
const app = new Hono();
${body}
export default withConsentedge(() => ({}), { fetch: (request: Request, env: unknown, ctx: unknown) => app.fetch(request, env, ctx) });
`,
  });
  return analyzed(root);
}

function entries(result: Analyzed): string[] {
  return result.graph.entries.map(
    (entry) => `${entry.kind} ${entryKey(entry)} ${entry.inputs.length}`,
  );
}

test("every way to register a route gives entries", async () => {
  const result = await routes(`
    app.get("/a", () => respond("a")).post("/a", () => respond(readQuery("account", "q")));
    app.all("/b/*", () => respond("b"));
    app.on(["PUT", "patch"], ["/c", "/d"], () => respond("c"));
    app.delete("/e/:id{[0-9]+}", () => respond("e"));
    const v2 = app.basePath("/v2");
    v2.get("/f", () => respond("f"));
    const sub = new Hono();
    sub.get("/", () => respond("root of sub"));
    app.route("/sub", sub);
  `);
  expect(result.problems).toEqual([]);
  expect(entries(result)).toEqual([
    "api GET /a 0",
    "api POST /a 1",
    "api ALL /b/* 0",
    "api PATCH /c 0",
    "api PUT /c 0",
    "api PATCH /d 0",
    "api PUT /d 0",
    "api DELETE /e/:id 0",
    "api GET /sub 0",
    "api GET /v2/f 0",
  ]);
});

test("a route is a page when its handler answers with HTML", async () => {
  const result = await routes(`
    app.get("/", (c) => c.html("<p>hi</p>"));
    app.get("/typed", () => respond("<p>hi</p>", { headers: { "content-type": "text/html" } }));
    app.get("/data", (c) => c.json({}));
  `);
  expect(entries(result)).toEqual(["page GET / 0", "api GET /data 0", "page GET /typed 0"]);
});

test("a middleware's inputs count for every route it covers, and next is no unknown call", async () => {
  const result = await routes(`
    app.use(async (c, next) => { readQuery("account", "all"); await next(); });
    app.use("/admin/*", async (c, next) => { readQuery("account", "admin"); await next(); });
    app.get("/admin/users", () => respond("users"));
    app.get("/public", () => respond("public"));
  `);
  expect(result.issues).toEqual([]);
  expect(entries(result)).toEqual(["api GET /admin/users 2", "api GET /public 1"]);
});

test("a middleware is matched to routes by what the patterns mean, also under a catch-all", async () => {
  const result = await routes(`
    app.use("/users/:id/*", async (c, next) => { readQuery("newsletter", "u"); await next(); });
    app.use("/api/*", async (c, next) => { readQuery("newsletter", "a"); await next(); });
    app.get("/users/:uid/profile", () => respond("profile"));
    app.get("/users", () => respond("list"));
    app.get("/api/x", () => respond("x"));
    app.all("*", () => respond("rest"));
  `);
  expect(result.issues).toEqual([]);
  // The parameter's name does not matter, and a request under /api/ or /users/1/ that only
  // the catch-all answers runs those middlewares too.
  expect(entries(result)).toEqual([
    "api ALL /* 2",
    "api GET /api/x 1",
    "api GET /users 0",
    "api GET /users/:uid/profile 1",
  ]);
  const map = await routeMap(result.graph);
  expect(
    map.routes.map((route) => [route.method, route.path, route.declarations.join(",")]),
  ).toEqual([
    ["ALL", "/*", "newsletter"],
    ["GET", "/api/x", "newsletter"],
    ["GET", "/users", ""],
    ["GET", "/users/:uid/profile", "newsletter"],
  ]);
});

test("what the fetch handler reads before the router counts for every route", async () => {
  const root = await project({
    "src/index.ts": `
import { readHeader, respond, withConsentedge } from "@consentedge/sdk";
import { Hono } from "hono";
const app = new Hono();
app.get("/a", () => respond("a"));
export default withConsentedge(() => ({}), {
  fetch(request: Request, env: unknown, ctx: unknown) {
    readHeader("account", "x-trace");
    return app.fetch(request, env, ctx);
  },
});
`,
  });
  const result = await analyzed(root);
  expect(result.issues).toEqual([]);
  expect(result.graph.entries).toEqual([
    {
      kind: "api",
      method: "GET",
      path: "/a",
      inputs: ["src/index.ts#fetch:headers:x-trace:account"],
      runs: [],
    },
  ]);
});

test("code tied to a declaration that takes no input belongs to the route that runs it", async () => {
  const root = await project({
    "src/index.ts": `
import { declaration, kv, readQuery, respond } from "@consentedge/sdk";
import { Hono } from "hono";
const previews = kv("CACHE", { declaration: "newsletter", prefix: "preview:", subject: "person" });
const warm = declaration("newsletter")(async () => { await previews.put("u1", "empty"); });
const app = new Hono();
app.post("/warm", async () => { await warm(); return respond("ok"); });
app.post("/both", async () => { await warm(); return respond(readQuery("account", "q")); });
app.get("/health", () => respond("ok"));
export default app;
`,
  });
  const result = await analyzed(root);
  expect(result.problems).toEqual([]);
  expect(result.issues).toEqual([]);
  const step = "src/index.ts#warm:step:newsletter";
  const put = "src/index.ts#warm:put:kv:CACHE/preview:";
  expect(result.graph.entries).toEqual([
    {
      kind: "api",
      method: "POST",
      path: "/both",
      inputs: ["src/index.ts#app.post(/both):query:q:account"],
      runs: [put, step],
    },
    { kind: "api", method: "GET", path: "/health", inputs: [], runs: [] },
    { kind: "api", method: "POST", path: "/warm", inputs: [], runs: [put, step] },
  ]);
  const map = await routeMap(result.graph);
  expect(map.routes.map((route) => [`${route.method} ${route.path}`, route.declarations])).toEqual([
    ["POST /both", ["account", "newsletter"]],
    ["GET /health", []],
    ["POST /warm", ["newsletter"]],
  ]);
});

test("a node an input leads to is not in runs, also through other nodes", async () => {
  const result = await handler(`
    const row = await users.first(["email"], {});
    await previews.put("u1", await digest(row));
    return respond("ok");
  `);
  expect(result.graph.entries.map((entry) => entry.runs)).toEqual([[]]);
});

test("a route path that is not a string literal is a problem with its place", async () => {
  const result = await routes(`
    const path = ["/", "a"].join("");
    app.get(path, () => respond("a"));
    app.route(path, new Hono());
  `);
  // The handler of a route that could not be read was not followed either: that is said too.
  expect(result.problems.map((problem) => [problem.code, problem.file, problem.line])).toEqual([
    ["route_not_literal", "src/index.ts", 7],
    ["unreached_code", "src/index.ts", 7],
    ["route_not_literal", "src/index.ts", 8],
  ]);
});

test("a route the protocol has no pattern for is a problem", async () => {
  const result = await routes(`
    app.get("/files/*/meta", () => respond("a"));
    app.on("PURGE", "/cache", () => respond("a"));
  `);
  expect(
    result.problems
      .filter((problem) => problem.code === "unsupported_route")
      .map((problem) => [problem.code, problem.message]),
  ).toEqual([
    ["unsupported_route", "The path /files/*/meta cannot be written as a route pattern"],
    ["unsupported_route", "The method PURGE is not one a route map can hold"],
  ]);
  // Their handlers were not followed.
  expect(result.problems.filter((problem) => problem.code === "unreached_code")).toHaveLength(2);
});

test("a project without withConsentedge and without a router has no entry", async () => {
  const root = await project({ "src/index.ts": `export const answer = 42;\n` });
  const result = await analyzed(root);
  expect(result.problems.map((problem) => problem.code)).toEqual(["no_entry"]);
  expect(result.graph.entries).toEqual([]);
});

test("a project that cannot be loaded throws a ProjectError", async () => {
  const { ProjectError } = await import("../src/index.ts");
  const missing = await project({});
  await expect(analyzed(missing)).rejects.toThrow(ProjectError);
  const broken = await project({ "tsconfig.json": "{ not json", "src/index.ts": "export {};" });
  await expect(analyzed(broken)).rejects.toThrow(/Cannot read tsconfig.json/);
});

test("code no entry reaches is not in the graph, and is a problem when it has data paths", async () => {
  const result = await handler(`return respond("ok");`, {
    "src/unused.ts": `
import { readQuery, respond } from "@consentedge/sdk";
export function never() { return respond(readQuery("account", "q")); }
export function harmless(text: string) { return text.trim().length; }
export function reads(request: Request) { return request.headers.get("user-agent"); }
export function sends() { return fetch("https://tracker.example/t"); }
export function logs(value: unknown) { console.log(value); }
`,
  });
  expect(result.graph.nodes).toEqual([]);
  expect(result.files).toContain("src/unused.ts");
  // Not reached is not the same as not there: each of these has data paths the graph lacks.
  expect(result.problems.map((problem) => [problem.code, problem.file, problem.line])).toEqual([
    ["unreached_code", "src/unused.ts", 3],
    ["unreached_code", "src/unused.ts", 5],
    ["unreached_code", "src/unused.ts", 6],
    ["unreached_code", "src/unused.ts", 7],
  ]);
  expect(result.problems.map((problem) => problem.message.split(",")[0])).toEqual([
    "This function calls respond of the SDK",
    "This function reads the request or the environment by itself",
    "This function calls fetch",
    "This function writes to the console",
  ]);
});

test("a lazy import, a constructor, a getter and a handler taken from a list are followed", async () => {
  const root = await project({
    "src/lazy.ts": `
import { readQuery } from "@consentedge/sdk";
export function later() { return readQuery("account", "lazy"); }
export class Box {
  constructor() { readQuery("account", "made"); }
  get value() { return readQuery("account", "got"); }
}
`,
    "src/index.ts": `
import { readQuery, respond, withConsentedge } from "@consentedge/sdk";
import { Hono } from "hono";
import { Box } from "./lazy.ts";
const app = new Hono();
const handlers = [() => respond(readQuery("account", "listed"))];
app.get("/lazy", async () => { const lazy = await import("./lazy.ts"); return respond(lazy.later()); });
app.get("/box", () => respond(new Box().value));
app.get("/list", handlers[0]);
export default withConsentedge(() => ({}), { fetch: (request: Request, env: unknown, ctx: unknown) => app.fetch(request, env, ctx) });
`,
  });
  const result = await analyzed(root);
  expect(result.problems).toEqual([]);
  expect(result.issues).toEqual([]);
  const map = await routeMap(result.graph);
  expect(
    map.routes.map((route) => [route.path, route.inputs.map((input) => input.name).toSorted()]),
  ).toEqual([
    ["/box", ["got", "made"]],
    ["/lazy", ["lazy"]],
    ["/list", ["listed"]],
  ]);
});

test("a route whose handler is no function is a problem, not an empty route", async () => {
  const result = await routes(`
    const table: Record<string, () => Response> = {};
    app.get("/dynamic", table["x"] as never);
    app.onError((error, c) => { console.error(error); return c.text("failed", 500); });
  `);
  // The error handler is followed: it is no code that nothing reaches.
  expect(result.problems.map((problem) => problem.code)).toEqual(["route_without_handler"]);
});

// ---------------------------------------------------------------------------------------------
// Values written into objects, thrown, and put into a response
// ---------------------------------------------------------------------------------------------

/** The edges that lead into the response a handler builds by itself, as `from` IDs. */
function intoResponse(result: Analyzed): string[] {
  return result.graph.edges
    .filter((edge) => edge.to === `${at}:response`)
    .map((edge) => edge.from)
    .toSorted();
}

test.each([
  ["a member assigned later", "const holder: { v?: unknown } = {};", "holder.v = x;", "holder.v"],
  ["a list", "const list: unknown[] = [];", "list.push(x);", "list[0]"],
  ["a map", "const map = new Map<string, unknown>();", 'map.set("k", x);', 'map.get("k")'],
  [
    "a field of a class instance",
    "class Box { v: unknown; set(x: unknown) { this.v = x; } }\n    const box = new Box();",
    "box.set(x);",
    "box.v",
  ],
  [
    "Object.assign",
    "const target: Record<string, unknown> = {};",
    "Object.assign(target, { x });",
    "target",
  ],
  [
    "an object handed to a helper that writes into it",
    "const list: unknown[] = [];\n    const add = (to: unknown[], item: unknown) => { to.push(item); };",
    "add(list, x);",
    "list.join()",
  ],
  ["a variable outside the function", "let kept: unknown;", "kept = x;", "kept"],
  ["a destructuring assignment", "let kept: unknown;", "[kept] = [x];", "kept"],
])(
  "what declaration code writes into %s is followed to the response",
  async (_name, setup, write, read) => {
    const result = await handler(`
    ${setup}
    const stash = declaration("newsletter")((x: string | null) => { ${write} return 1; });
    await stash(readQuery("newsletter", "q"));
    return new Response(JSON.stringify(${read}));
  `);
    expect(result.problems).toEqual([]);
    expect(result.issues).toEqual([]);
    expect(intoResponse(result)).toEqual([`${at}.stash:step:newsletter`]);
    expect(nodeOf(result.graph, `${at}:response`)).toMatchObject({
      kind: "output",
      sink: "response",
      labels: ["newsletter"],
    });
  },
);

test("writes into objects are followed outside declaration code too", async () => {
  const result = await handler(`
    const holder: { v?: unknown } = {};
    holder.v = readQuery("account", "q");
    const list: unknown[] = [];
    list.push(readQuery("account", "r"));
    return respond({ a: holder.v, b: list[0] } as never);
  `);
  expect(result.issues).toEqual([]);
  expect(edgesOf(result.graph)).toEqual([
    `${at}:query:q:account -> ${at}:respond`,
    `${at}:query:r:account -> ${at}:respond`,
  ]);
});

test("a thrown value goes to the catch around the call", async () => {
  const result = await handler(`
    const check = declaration("newsletter")((x: string | null) => { throw new Error(String(x)); });
    try {
      await check(readQuery("newsletter", "q"));
    } catch (error) {
      return new Response(String(error));
    }
    return respond("ok");
  `);
  expect(result.issues).toEqual([]);
  expect(edgesOf(result.graph)).toEqual([
    `${at}.check:step:newsletter -> ${at}.check:throw`,
    `${at}.check:throw -> ${at}:response`,
    `${at}:query:q:newsletter -> ${at}.check:step:newsletter`,
  ]);
});

test("a value thrown out of its handler is reported: the path ends where nothing follows it", async () => {
  const result = await handler(`
    const check = declaration("newsletter")((x: string | null) => { throw new Error(String(x)); });
    await check(readQuery("newsletter", "q"));
    return respond("ok");
  `);
  expect(codes(result)).toEqual([
    `unlabelled ${at}.check:throw`,
    `label_dropped ${at}.check:throw`,
  ]);
});

test("a response a router's context builds is an output, and so is what handlers keep in the context", async () => {
  const result = await routes(`
    let leaked: unknown;
    const stash = declaration("newsletter")((x: string | null) => { leaked = x; return 1; });
    app.use("/kept", async (c, next) => { c.set("seen" as never, readQuery("account", "seen") as never); await next(); });
    app.get("/leak", async (c) => { await stash(readQuery("newsletter", "q")); return c.json({ leaked }); });
    app.get("/kept", (c) => c.text(String(c.get("seen" as never))));
  `);
  expect(result.problems).toEqual([]);
  expect(result.issues).toEqual([]);
  const outputs = result.graph.nodes.filter((node) => node.kind === "output");
  expect(outputs.map((node) => [node.id.split("#")[1], node.labels])).toEqual([
    ["app.get(/kept):response", ["account"]],
    ["app.get(/leak):response", ["newsletter"]],
  ]);
});

// ---------------------------------------------------------------------------------------------
// Labels where paths merge
// ---------------------------------------------------------------------------------------------

test("data that flows into a declaration that does not depend on its label is a problem", async () => {
  const outside = await handler(`
    await users.insert({ id: readQuery("account", "id"), email: readQuery("newsletter", "q") });
    return respond("ok");
  `);
  expect(outside.problems.map((problem) => [problem.code, problem.message])).toEqual([
    [
      "label_outside_reach",
      "Data labelled newsletter flows into account, which does not depend on newsletter. Declare the dependency in PRIVACY.md, or keep the data out",
    ],
  ]);
  // The other way round is what a dependency is for: newsletter depends on account.
  const within = await handler(`
    await previews.put("k", readQuery("account", "q"));
    await digest(readQuery("account", "email"));
    return respond("ok");
  `);
  expect(within.problems).toEqual([]);
  expect(within.issues).toEqual([]);
});

test("the values a table read is chosen by lead into what was read", async () => {
  const result = await handler(`
    const row = await users.first(["email"], { day: readQuery("newsletter", "day") });
    await users.update({ id: "1" }, { email: row });
    return respond("ok");
  `);
  expect(edgesOf(result.graph)).toEqual([
    `${at}:first:d1:DB.users(email) -> ${at}:where:d1:DB.users`,
    `${at}:query:day:newsletter -> ${at}:where:d1:DB.users`,
    `${at}:where:d1:DB.users -> ${at}:update:d1:DB.users.email`,
  ]);
  // What was read says something of the newsletter value it was chosen by.
  expect(result.problems.map((problem) => problem.code)).toEqual(["label_outside_reach"]);
});

// ---------------------------------------------------------------------------------------------
// Setters, promise rejections, a router's error handler, markers kept in a variable
// ---------------------------------------------------------------------------------------------

test.each([
  [
    "a setter of a class that keeps the value in a private field",
    "class Box { #v: unknown; set value(x: unknown) { this.#v = x; } get value() { return this.#v; } }\n    const box = new Box();",
    "box.value = x;",
    "box.value",
  ],
  [
    "a setter written before its getter",
    "class Box { kept: unknown; set value(x: unknown) { this.kept = x; } get value() { return this.kept; } }\n    const box = new Box();",
    "box.value = x;",
    "box.value",
  ],
  [
    "a setter that keeps the value under another name",
    "class Box { other: unknown; set value(x: unknown) { this.other = x; } }\n    const box = new Box();",
    "box.value = x;",
    "box.other",
  ],
  [
    "a setter of an object literal",
    "let kept: unknown;\n    const holder = { set value(x: unknown) { kept = x; } };",
    "holder.value = x;",
    "kept",
  ],
  [
    "a setter reached through an interface",
    "interface Sink { value: unknown }\n    class Box implements Sink { kept: unknown; set value(x: unknown) { this.kept = x; } }\n    const box = new Box();\n    const sink: Sink = box;",
    "sink.value = x;",
    "box.kept",
  ],
  [
    "a setter of a class the object's class extends",
    "class Base { kept: unknown; set value(x: unknown) { this.kept = x; } }\n    class Box extends Base {}\n    const box = new Box();",
    "box.value = x;",
    "box.kept",
  ],
  [
    "a setter run by Object.assign",
    "class Box { kept: unknown; set value(x: unknown) { this.kept = x; } }\n    const box = new Box();",
    "Object.assign(box, { value: x });",
    "box.kept",
  ],
  [
    "a setter run by a compound assignment inside a method",
    "class Box { kept = ''; set value(x: string) { this.kept = x; } add(x: string) { this.value += x; } }\n    const box = new Box();",
    "box.add(String(x));",
    "box.kept",
  ],
])("what is assigned to %s is followed to the response", async (_name, setup, write, read) => {
  const result = await handler(`
    ${setup}
    const stash = declaration("newsletter")((x: string | null) => { ${write} return 1; });
    await stash(readQuery("newsletter", "q"));
    return new Response(JSON.stringify(${read}));
  `);
  expect(result.problems).toEqual([]);
  expect(result.issues).toEqual([]);
  expect(intoResponse(result)).toEqual([`${at}.stash:step:newsletter`]);
});

test("a setter that writes to a store is an output of the route that assigns", async () => {
  const result = await handler(`
    class Draft {
      set text(value: string | null) { void previews.put("latest", value as never); }
    }
    new Draft().text = readQuery("newsletter", "q") as never;
    return respond("ok");
  `);
  expect(result.problems).toEqual([]);
  expect(result.issues).toEqual([]);
  expect(edgesOf(result.graph)).toEqual([
    `${at}:query:q:newsletter -> ${at}.Draft.text:put:kv:CACHE/preview:`,
  ]);
});

test("the value a promise rejects with goes to its catch handler", async () => {
  const result = await handler(`
    const check = declaration("newsletter")(async (x: string | null) => { throw new Error(String(x)); });
    const failing = async (x: string | null) => { await Promise.resolve(); return Promise.reject(new Error(String(x))); };
    const first = await check(readQuery("newsletter", "a")).catch((error: unknown) => String(error));
    const second = await failing(readQuery("account", "b")).then(() => "fine", (error: unknown) => String(error));
    return new Response(JSON.stringify([first, second]));
  `);
  expect(result.problems).toEqual([]);
  expect(result.issues).toEqual([]);
  expect(intoResponse(result)).toEqual([
    `${at}.check:step:newsletter`,
    `${at}.check:throw`,
    `${at}.failing:throw`,
  ]);
  expect(edgesOf(result.graph)).toContain(`${at}:query:b:account -> ${at}.failing:throw`);
});

test("a rejection goes to the catch around the await, also through a chain", async () => {
  const result = await handler(`
    const check = declaration("newsletter")(async (x: string | null) => { throw new Error(String(x)); });
    try {
      await check(readQuery("newsletter", "q")).then((value) => value).finally(() => undefined);
    } catch (error) {
      return new Response(String(error));
    }
    return respond("ok");
  `);
  expect(result.issues).toEqual([]);
  expect(intoResponse(result)).toEqual([`${at}.check:throw`]);
});

test("a rejection nobody handles is reported like a value thrown out of its handler", async () => {
  const result = await handler(`
    const failing = async (x: string | null) => Promise.reject(new Error(String(x)));
    await failing(readQuery("account", "q")).then(() => "fine");
    return respond("ok");
  `);
  expect(codes(result)).toEqual([
    `unlabelled ${at}.failing:throw`,
    `label_dropped ${at}.failing:throw`,
  ]);
});

test("what a route throws goes to the router's error handler, and the handler counts for the route", async () => {
  const result = await routes(`
    const check = declaration("newsletter")((x: string | null) => { throw new Error(String(x)); });
    app.get("/fails", async () => { await check(readQuery("newsletter", "q")); return respond("ok"); });
    app.get("/fine", () => respond("fine"));
    app.onError((error, c) => { readQuery("account", "trace"); return c.json({ message: String(error) }, 500); });
  `);
  expect(result.problems).toEqual([]);
  expect(result.issues).toEqual([]);
  const response = result.graph.nodes.find((node) => node.kind === "output");
  expect(response).toMatchObject({ sink: "response", labels: ["newsletter"] });
  expect(edgesOf(result.graph).filter((edge) => edge.endsWith(response?.id ?? "?"))).toEqual([
    "src/index.ts#check:throw -> src/index.ts#app.onError():response",
  ]);
  // The error handler runs for every route of its router: what it reads is theirs.
  const map = await routeMap(result.graph);
  expect(map.routes.map((route) => [route.path, route.declarations])).toEqual([
    ["/fails", ["account", "newsletter"]],
    ["/fine", ["account"]],
  ]);
});

test("a mounted router has the error handler of the router around it, unless it has its own", async () => {
  const result = await routes(`
    const fail = (name: string) => { throw new Error(String(readQuery("account", name))); };
    const inner = new Hono();
    inner.get("/a", () => fail("a"));
    const own = new Hono();
    own.get("/b", () => fail("b"));
    own.onError((error, c) => c.text("own " + String(error)));
    app.route("/inner", inner);
    app.route("/own", own);
    app.onError((error, c) => c.text("outer " + String(error)));
  `);
  expect(result.problems).toEqual([]);
  expect(result.issues).toEqual([]);
  expect(
    result.graph.edges.filter((edge) => edge.to.endsWith(":response")).map((edge) => edge.to),
  ).toEqual(["src/index.ts#app.onError():response", "src/index.ts#own.onError():response"]);
});

test("a marker kept in a variable or a member and applied later is declaration code", async () => {
  const result = await handler(`
    const mark = declaration("newsletter");
    const marks = { account: declaration("account") };
    const pick = () => mark;
    const one = mark((x: string | null) => String(x));
    const two = marks.account((x: string | null) => String(x));
    const three = pick()((x: string | null) => String(x));
    class Mailer {
      @mark
      async send(x: unknown) { return label(open(x as never)); }
    }
    return respond(combine([
      await one(readQuery("newsletter", "a")),
      await two(readQuery("account", "b")),
      await three(readQuery("newsletter", "c")),
      await new Mailer().send(readQuery("newsletter", "d")),
    ] as never));
  `);
  expect(result.problems).toEqual([]);
  expect(result.issues).toEqual([]);
  expect(
    result.graph.nodes.filter((node) => node.kind === "step" && node.id.includes(":step:")),
  ).toMatchObject([
    // A function is named by the call it is passed to; one wrapped by a curried call takes the
    // name of the variable (README, "Node IDs").
    { id: `${at}.Mailer.send:step:newsletter`, labels: ["newsletter"] },
    { id: `${at}.mark():step:newsletter`, labels: ["newsletter"] },
    { id: `${at}.marks.account():step:account`, labels: ["account"] },
    { id: `${at}.three:step:newsletter`, labels: ["newsletter"] },
  ]);
});

test("a marker whose ID is no literal, kept in a variable, still leaves its step without a label", async () => {
  const result = await handler(`
    const id = String(Math.random());
    const mark = declaration(id as never);
    const step = mark((x: string | null) => String(x));
    return respond(await step(readQuery("newsletter", "a")));
  `);
  expect(codes(result)).toContain(`unlabelled ${at}.mark():step:?`);
});

test("what handlers keep in a router's context is read through c.var too", async () => {
  const result = await routes(`
    app.use("/kept", async (c, next) => { c.set("seen" as never, readQuery("account", "seen") as never); await next(); });
    app.get("/kept", (c) => c.text(String((c.var as { seen: unknown }).seen)));
  `);
  expect(result.problems).toEqual([]);
  expect(result.issues).toEqual([]);
  expect(result.graph.nodes.find((node) => node.kind === "output")).toMatchObject({
    labels: ["account"],
  });
});

test("what a helper writes into an object it was handed goes back to the caller's name", async () => {
  const result = await handler(`
    const made = (globalThis as any).structuredClone({}) as { v?: unknown; list: unknown[] };
    const fill = (into: { v?: unknown }, x: unknown) => { into.v = x; };
    const add = (into: { list: unknown[] }, x: unknown) => { into.list.push(x); };
    fill(made, readQuery("account", "a"));
    add(made, readQuery("account", "b"));
    return new Response(JSON.stringify(made));
  `);
  expect(result.problems).toEqual([]);
  expect(result.issues).toEqual([]);
  expect(intoResponse(result)).toEqual([`${at}:query:a:account`, `${at}:query:b:account`]);
});

test("an assignment into an object the analysis cannot find again is a problem, never silent", async () => {
  const result = await handler(`
    const made = (globalThis as any).structuredClone({}) as { v?: unknown };
    const kept = [made];
    made.v = readQuery("account", "a");
    ((globalThis as any).shared as { v?: unknown }).v = readQuery("account", "b");
    return new Response(JSON.stringify(kept));
  `);
  expect(result.problems.map((problem) => [problem.code, problem.line])).toEqual([
    ["untracked_write", 20],
    ["untracked_write", 21],
  ]);
  expect(result.problems[0]?.message).toContain("handed on before");
  expect(result.problems[1]?.message).toContain("nothing the analysis follows names the object");
  expect(codes(result).toSorted()).toEqual([
    `label_dropped ${at}:write:((globalThisasany).sharedas{v?:unknown})`,
    `label_dropped ${at}:write:made`,
    `unlabelled ${at}:write:((globalThisasany).sharedas{v?:unknown})`,
    `unlabelled ${at}:write:made`,
  ]);
});
