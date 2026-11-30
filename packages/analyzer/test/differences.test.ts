/**
 * One fixture for each kind of structural difference the generic diff can produce. The tests do
 * not exercise code paths of the analyzer per case: there are none. They show that the one
 * mechanism, `diffGraph` over two graphs and `detectDrift` over the result, reports them all.
 */
import path from "node:path";
import {
  compareDeclarations,
  detectDrift,
  declarationsForRequest,
  diffGraph,
  entryKey,
  hashGraph,
  routeMap,
  snapshotDeclarations,
  type GraphDifference,
} from "@consentedge/schema";
import { expect, test } from "vitest";
import { analyzed, fixture, FIXTURES } from "./helpers.ts";

const signup = "src/routes.ts#app.post(/signup)";
const show = "src/routes.ts#app.get(/users/:id)";
const email = "src/routes.ts#app.get(/users/:id/email)";
const newsletter = "src/routes.ts#app.post(/newsletter/:id)";
const publish = "src/routes.ts#publish";

/** Each overlay of `fixtures/differences` and the differences it makes to the clean project. */
const CASES: Record<string, string[]> = {
  "node-added": [
    `node added ${signup}:query:ref:account [account]`,
    "entry changed POST /signup [account]",
  ],
  "node-removed": [
    `node removed ${newsletter}:send:queue:JOBS [account,catalogue,newsletter]`,
    `edge removed src/newsletter.ts#compose:step:newsletter -> ${newsletter}:send:queue:JOBS [account,catalogue,newsletter]`,
  ],
  "node-changed": [
    `node changed ${show}:first:d1:DB.users(email,id) [account,newsletter]`,
    `node changed ${show}:respond [account,newsletter]`,
    `node changed ${show}:where:d1:DB.users [account,newsletter]`,
    `node changed ${newsletter}:first:d1:DB.users(email) [account,newsletter]`,
    `node changed ${newsletter}:where:d1:DB.users [account,newsletter]`,
    `node changed ${signup}:insert:d1:DB.users.email [account,newsletter]`,
  ],
  "edge-added": [
    `edge added ${signup}:field:id -> ${signup}:insert:d1:DB.users.created_at [account]`,
    // An input now leads to the write of created_at: the entry no longer names it in runs.
    "entry changed POST /signup [account]",
  ],
  "edge-removed": [
    `edge removed ${signup}:field:id -> ${signup}:insert:d1:DB.users.id [account]`,
    // No input leads to the write of id any more: the entry names it in runs.
    "entry changed POST /signup [account]",
  ],
  "entry-added": [
    `node added ${email}:first:d1:DB.users(email) [account]`,
    `node added ${email}:params:id:account [account]`,
    `node added ${email}:respond [account]`,
    `node added ${email}:where:d1:DB.users [account]`,
    `edge added ${email}:first:d1:DB.users(email) -> ${email}:where:d1:DB.users [account]`,
    `edge added ${email}:params:id:account -> ${email}:where:d1:DB.users [account]`,
    `edge added ${email}:where:d1:DB.users -> ${email}:respond [account]`,
    "entry added GET /users/:id/email [account]",
  ],
  "entry-removed": [
    `node removed ${show}:first:d1:DB.users(email,id) [account]`,
    `node removed ${show}:params:id:account [account]`,
    `node removed ${show}:respond [account]`,
    `node removed ${show}:where:d1:DB.users [account]`,
    `edge removed ${show}:first:d1:DB.users(email,id) -> ${show}:where:d1:DB.users [account]`,
    `edge removed ${show}:params:id:account -> ${show}:where:d1:DB.users [account]`,
    `edge removed ${show}:where:d1:DB.users -> ${show}:respond [account]`,
    "entry removed GET /users/:id [account]",
  ],
  "entry-changed": ["entry changed GET /users/:id [account]"],
  // Code tied to a declaration that no input leads into: the entry names what it runs.
  "entry-runs": [
    `node added ${publish}:put:kv:CACHE/edition: [catalogue]`,
    `node added ${publish}:step:catalogue [catalogue]`,
    "entry added POST /editions [catalogue]",
  ],
};

/** A difference that is no data path: the overlay adds a route that reads and runs nothing. */
const NO_DATA_PATH: Record<string, string[]> = {
  "static-route": ["entry added GET /health []"],
};

function line(difference: GraphDifference): string {
  return `${difference.element} ${difference.change} ${difference.key} [${difference.touches.join(",")}]`;
}

async function differences(name: string): Promise<GraphDifference[]> {
  const clean = await analyzed(path.join(FIXTURES, "clean"));
  const changed = await analyzed(await fixture("clean", `differences/${name}`));
  expect(changed.problems).toEqual([]);
  expect(changed.issues).toEqual([]);
  return diffGraph(clean.graph, changed.graph).differences;
}

test.each(Object.entries({ ...CASES, ...NO_DATA_PATH }))(
  "%s: the diff lists exactly what changed",
  async (name, expected) => {
    expect((await differences(name)).map(line)).toEqual(expected);
  },
);

test("the fixtures cover every kind of difference the diff can produce", async () => {
  const seen = new Set<string>();
  for (const name of Object.keys(CASES)) {
    for (const difference of await differences(name)) {
      seen.add(`${difference.element} ${difference.change}`);
    }
  }
  // An edge has no content besides its two ends, so it is added or removed, never changed.
  expect([...seen].toSorted()).toEqual([
    "edge added",
    "edge removed",
    "entry added",
    "entry changed",
    "entry removed",
    "node added",
    "node changed",
    "node removed",
  ]);
});

test("the clean project has no difference to itself", async () => {
  const clean = await analyzed(path.join(FIXTURES, "clean"));
  const again = await analyzed(await fixture("clean"));
  expect(diffGraph(clean.graph, again.graph).differences).toEqual([]);
});

test.each(Object.keys(CASES))(
  "%s: with unchanged declarations every difference is drift",
  async (name) => {
    const clean = await analyzed(path.join(FIXTURES, "clean"));
    const snapshots = await snapshotDeclarations(clean.policy);
    const found = await differences(name);
    const result = detectDrift({ differences: found }, compareDeclarations(snapshots, snapshots));
    expect(result.ok).toBe(false);
    // Each difference is reported once for each declaration it touches, or once for none.
    expect(result.drift.map((entry) => entry.difference)).toEqual(
      found.flatMap((difference) =>
        Array.from({ length: Math.max(1, difference.touches.length) }, () => difference),
      ),
    );
    for (const entry of result.drift) {
      expect(entry.reason).toBe(
        entry.difference.touches.length === 0 ? "unlabelled" : "declaration_unchanged",
      );
    }
  },
);

test("a route that reads nothing comes and goes without drift", async () => {
  const clean = await analyzed(path.join(FIXTURES, "clean"));
  const snapshots = await snapshotDeclarations(clean.policy);
  const unchanged = compareDeclarations(snapshots, snapshots);
  const found = await differences("static-route");
  expect(found.map((difference) => difference.nodes)).toEqual([[]]);
  const none = { ok: true, drift: [], raise: [], tier: null };
  expect(detectDrift({ differences: found }, unchanged)).toEqual(none);
  const changed = await analyzed(await fixture("clean", "differences/static-route"));
  expect(detectDrift(diffGraph(changed.graph, clean.graph), unchanged)).toEqual(none);
  // The route is in the graph and in the route map, with no declaration.
  const route = (await routeMap(changed.graph)).routes.find((entry) => entry.path === "/health");
  expect(route).toEqual({
    kind: "api",
    method: "GET",
    path: "/health",
    inputs: [],
    declarations: [],
  });
  expect((await routeMap(changed.graph)).graph).toBe(await hashGraph(changed.graph));
});

test("a declaration whose code runs in a route's handler is in the route map for that route", async () => {
  const changed = await analyzed(await fixture("clean", "differences/entry-runs"));
  expect(changed.graph.entries.find((entry) => entryKey(entry) === "POST /editions")).toEqual({
    kind: "api",
    method: "POST",
    path: "/editions",
    inputs: [],
    runs: [`${publish}:put:kv:CACHE/edition:`, `${publish}:step:catalogue`],
  });
  const map = await routeMap(changed.graph);
  expect(declarationsForRequest(map, "POST", "/editions")?.declarations).toEqual(["catalogue"]);
});

test("without a stored graph everything is added, and new declarations match it", async () => {
  const clean = await analyzed(path.join(FIXTURES, "clean"));
  const diff = diffGraph(null, clean.graph);
  expect(diff.differences.every((difference) => difference.change === "added")).toBe(true);
  expect(diff.differences).toHaveLength(
    clean.graph.nodes.length + clean.graph.edges.length + clean.graph.entries.length,
  );
  const snapshots = await snapshotDeclarations(clean.policy);
  expect(detectDrift(diff, compareDeclarations(null, snapshots))).toEqual({
    ok: true,
    drift: [],
    raise: [],
    tier: null,
  });
});
