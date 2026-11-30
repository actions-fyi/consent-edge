/** Flows across functions and modules (`fixtures/cross-module`). */
import path from "node:path";
import { expect, test } from "vitest";
import { analyzed, edgesOf, FIXTURES } from "./helpers.ts";

const project = path.join(FIXTURES, "cross-module");

test("the project is valid", async () => {
  const result = await analyzed(project);
  expect(result.problems).toEqual([]);
  expect(result.issues).toEqual([]);
});

test("a value is followed from the store through three modules to the response", async () => {
  const { graph } = await analyzed(project);
  // data.ts reads the row the ID chooses, pick.ts takes the member, handlers.ts responds.
  expect(edgesOf(graph)).toEqual([
    "src/data.ts#load:first:d1:DB.users(email) -> src/data.ts#load:where:d1:DB.users",
    "src/data.ts#load:where:d1:DB.users -> src/pick.ts#pick:field:email",
    "src/handlers.ts#show:params:id:account -> src/data.ts#load:where:d1:DB.users",
    "src/pick.ts#pick:field:email -> src/handlers.ts#show:respond",
  ]);
});

test("the SDK's functions are found through a module that passes them on", async () => {
  const { graph } = await analyzed(project);
  // handlers.ts and pick.ts import from ./sdk.ts, which re-exports @consentedge/sdk.
  expect(graph.nodes.map((node) => node.id)).toEqual([
    "src/data.ts#load:first:d1:DB.users(email)",
    "src/data.ts#load:where:d1:DB.users",
    "src/handlers.ts#session:cookies:session:account",
    "src/handlers.ts#show:params:id:account",
    "src/handlers.ts#show:respond",
    "src/pick.ts#pick:field:email",
  ]);
});

test("routes of a mounted router get its prefix; a middleware's inputs count for the routes it covers", async () => {
  const { graph } = await analyzed(project);
  const inputs = [
    "src/data.ts#load:first:d1:DB.users(email)",
    "src/handlers.ts#session:cookies:session:account",
    "src/handlers.ts#show:params:id:account",
  ];
  expect(graph.entries).toEqual([
    // Outside /api/*: the middleware does not run, and the handler reads nothing.
    { kind: "api", method: "GET", path: "/about", inputs: [], runs: [] },
    { kind: "api", method: "GET", path: "/api/accounts/:id", inputs, runs: [] },
    // A final optional parameter gives two patterns.
    { kind: "api", method: "GET", path: "/api/accounts/:id/copy", inputs, runs: [] },
    { kind: "api", method: "GET", path: "/api/accounts/:id/copy/:format", inputs, runs: [] },
  ]);
});
