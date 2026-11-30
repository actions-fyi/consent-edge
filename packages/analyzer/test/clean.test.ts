import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  DataGraphSchema,
  canonicalGraph,
  hashGraph,
  isRequestEntry,
  routeMap,
} from "@consentedge/schema";
import * as v from "valibot";
import { expect, test } from "vitest";
import { analyzed, edgesOf, fixture, FIXTURES, nodeOf } from "./helpers.ts";

const clean = path.join(FIXTURES, "clean");

test("the clean project gives a valid graph without problems", async () => {
  const result = await analyzed(clean);
  expect(result.problems).toEqual([]);
  expect(result.issues).toEqual([]);
  expect(v.is(DataGraphSchema, result.graph)).toBe(true);
  expect(result.graph).toEqual(canonicalGraph(result.graph));
  expect(result.files).toEqual([
    "src/index.ts",
    "src/newsletter.ts",
    "src/routes.ts",
    "src/stores.ts",
    "src/tracking.ts",
  ]);
});

test("every route is an entry by method and path pattern, with the inputs it reads", async () => {
  const { graph } = await analyzed(clean);
  expect(graph.entries.filter(isRequestEntry)).toEqual([
    {
      kind: "page",
      method: "GET",
      path: "/",
      inputs: ["src/routes.ts#app.get(/):cookies:_perf_id:performance-tracking"],
      runs: [],
    },
    {
      kind: "api",
      method: "POST",
      path: "/newsletter/:id",
      inputs: [
        "src/routes.ts#app.post(/newsletter/:id):first:d1:DB.users(email)",
        "src/routes.ts#app.post(/newsletter/:id):get:kv:CACHE/edition:",
        "src/routes.ts#app.post(/newsletter/:id):params:id:account",
      ],
      runs: [],
    },
    {
      kind: "api",
      method: "POST",
      path: "/signup",
      inputs: ["src/routes.ts#app.post(/signup):body:account"],
      // The column gets a plain value: no input leads to this write.
      runs: ["src/routes.ts#app.post(/signup):insert:d1:DB.users.created_at"],
    },
    {
      kind: "api",
      method: "GET",
      path: "/users/:id",
      inputs: [
        "src/routes.ts#app.get(/users/:id):first:d1:DB.users(email,id)",
        "src/routes.ts#app.get(/users/:id):params:id:account",
      ],
      runs: [],
    },
  ]);
});

test("the queue consumer and the scheduled job are entries, with the inputs they read", async () => {
  const { graph } = await analyzed(clean);
  expect(graph.entries.filter((entry) => !isRequestEntry(entry))).toEqual([
    {
      kind: "queue",
      at: "src/index.ts#<module>",
      inputs: [
        "src/index.ts#consume:receive:queue:JOBS",
        "src/newsletter.ts#Mailer.deliver:external:mailer.example",
      ],
      runs: [],
    },
    // The scheduled job reads nothing and runs nothing labelled: an entry, and no data path.
    { kind: "scheduled", at: "src/index.ts#<module>", inputs: [], runs: [] },
  ]);
  // They come after the request entries, and the route map does not have them.
  expect(graph.entries.map(isRequestEntry)).toEqual([true, true, true, true, false, false]);
  expect((await routeMap(graph)).routes.map((route) => `${route.method} ${route.path}`)).toEqual([
    "GET /",
    "POST /newsletter/:id",
    "POST /signup",
    "GET /users/:id",
  ]);
  expect(nodeOf(graph, "src/index.ts#consume:receive:queue:JOBS")).toEqual({
    kind: "input",
    id: "src/index.ts#consume:receive:queue:JOBS",
    labels: ["account", "catalogue", "newsletter"],
    at: "src/index.ts#consume",
    source: "store",
    name: "queue:JOBS",
    sdk: true,
  });
});

test("inputs carry the label of the declaration they are read under", async () => {
  const { graph } = await analyzed(clean);
  expect(nodeOf(graph, "src/routes.ts#app.post(/signup):body:account")).toEqual({
    kind: "input",
    id: "src/routes.ts#app.post(/signup):body:account",
    labels: ["account"],
    at: "src/routes.ts#app.post(/signup)",
    source: "body",
    sdk: true,
  });
  expect(
    nodeOf(graph, "src/routes.ts#app.get(/):cookies:_perf_id:performance-tracking"),
  ).toMatchObject({
    source: "cookies",
    name: "_perf_id",
    labels: ["performance-tracking"],
  });
  // A table read is labelled with the declarations of the columns it names.
  expect(
    nodeOf(graph, "src/routes.ts#app.get(/users/:id):first:d1:DB.users(email,id)"),
  ).toMatchObject({
    source: "store",
    name: "d1:DB.users",
    labels: ["account"],
  });
  // A key-value read carries the store's declaration.
  expect(
    nodeOf(graph, "src/routes.ts#app.post(/newsletter/:id):get:kv:CACHE/edition:"),
  ).toMatchObject({
    name: "kv:CACHE/edition:",
    labels: ["catalogue"],
  });
});

test("a step carries its declaration and every label that leads into it", async () => {
  const { graph } = await analyzed(clean);
  expect(nodeOf(graph, "src/newsletter.ts#compose:step:newsletter")).toEqual({
    kind: "step",
    id: "src/newsletter.ts#compose:step:newsletter",
    labels: ["account", "catalogue", "newsletter"],
    at: "src/newsletter.ts#compose",
  });
  expect(edgesOf(graph)).toEqual(
    expect.arrayContaining([
      // The row is chosen by the ID of the path: the read and the ID merge in a step.
      "src/routes.ts#app.post(/newsletter/:id):first:d1:DB.users(email) -> src/routes.ts#app.post(/newsletter/:id):where:d1:DB.users",
      "src/routes.ts#app.post(/newsletter/:id):params:id:account -> src/routes.ts#app.post(/newsletter/:id):where:d1:DB.users",
      "src/routes.ts#app.post(/newsletter/:id):where:d1:DB.users -> src/newsletter.ts#compose:step:newsletter",
      "src/routes.ts#app.post(/newsletter/:id):get:kv:CACHE/edition: -> src/newsletter.ts#compose:step:newsletter",
      "src/newsletter.ts#compose:step:newsletter -> src/routes.ts#app.post(/newsletter/:id):send:queue:JOBS",
    ]),
  );
});

test("steps that keep labels are nodes: field transforms, combine merges", async () => {
  const { graph } = await analyzed(clean);
  const signup = "src/routes.ts#app.post(/signup)";
  expect(edgesOf(graph).filter((edge) => edge.startsWith(signup))).toEqual([
    `${signup}:body:account -> ${signup}:field:email`,
    `${signup}:body:account -> ${signup}:field:id`,
    `${signup}:combine -> ${signup}:respond`,
    `${signup}:field:email -> ${signup}:insert:d1:DB.users.email`,
    `${signup}:field:id -> ${signup}:combine`,
    `${signup}:field:id -> ${signup}:insert:d1:DB.users.id`,
  ]);
});

test("outputs name their sink and target; a table write is one output per column", async () => {
  const { graph } = await analyzed(clean);
  expect(nodeOf(graph, "src/routes.ts#app.post(/signup):respond")).toMatchObject({
    kind: "output",
    sink: "response",
    labels: ["account"],
  });
  // A column that gets a plain value is still a place where the declaration's data goes.
  expect(nodeOf(graph, "src/routes.ts#app.post(/signup):insert:d1:DB.users.created_at")).toEqual({
    kind: "output",
    id: "src/routes.ts#app.post(/signup):insert:d1:DB.users.created_at",
    labels: ["account"],
    at: "src/routes.ts#app.post(/signup)",
    sink: "store",
    target: "d1:DB.users",
  });
  expect(nodeOf(graph, "src/newsletter.ts#Mailer.deliver:outbound:mailer.example")).toMatchObject({
    sink: "host",
    target: "mailer.example",
    labels: ["account", "catalogue", "newsletter"],
  });
  expect(nodeOf(graph, "src/routes.ts#app.post(/newsletter/:id):send:queue:JOBS")).toMatchObject({
    sink: "store",
    target: "queue:JOBS",
  });
});

test("outbound is an output to the host and an input from it, both tied to the step", async () => {
  const { graph } = await analyzed(clean);
  const deliver = "src/newsletter.ts#Mailer.deliver";
  expect(nodeOf(graph, `${deliver}:external:mailer.example`)).toMatchObject({
    kind: "input",
    source: "external",
    name: "mailer.example",
    labels: ["newsletter"],
    sdk: true,
  });
  expect(edgesOf(graph).filter((edge) => edge.includes(deliver))).toEqual([
    `src/index.ts#consume:receive:queue:JOBS -> ${deliver}:step:newsletter`,
    `${deliver}:external:mailer.example -> ${deliver}:step:newsletter`,
    `${deliver}:step:newsletter -> ${deliver}:outbound:mailer.example`,
  ]);
});

test("the route map of the graph lists what each route can reach", async () => {
  const { graph } = await analyzed(clean);
  const map = await routeMap(graph);
  expect(map.routes.map((route) => [route.method, route.path, route.declarations])).toEqual([
    ["GET", "/", ["performance-tracking"]],
    ["POST", "/newsletter/:id", ["account", "catalogue", "newsletter"]],
    ["POST", "/signup", ["account"]],
    ["GET", "/users/:id", ["account"]],
  ]);
});

test("the analysis is deterministic", async () => {
  const first = await analyzed(clean);
  const second = await analyzed(await fixture("clean"));
  expect(JSON.stringify(second.graph)).toBe(JSON.stringify(first.graph));
  expect(await hashGraph(second.graph)).toBe(await hashGraph(first.graph));
});

test("moving code inside a file is no difference: nodes have no line numbers", async () => {
  const root = await fixture("clean");
  const before = await analyzed(root);
  const file = path.join(root, "src/routes.ts");
  const text = await readFile(file, "utf8");
  await writeFile(file, text.replace("export const app", "\n\n// moved down\n\nexport const app"));
  const after = await analyzed(root);
  expect(after.graph).toEqual(before.graph);
  expect(after.locations).not.toEqual(before.locations);
});

test("the build module the CLI emits is not analyzed", async () => {
  const result = await analyzed(clean);
  expect(result.buildModules).toEqual([]);
  expect(result.files).not.toContain("consentedge.build.ts");
});
