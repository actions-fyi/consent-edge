/**
 * The ways a value travels beyond plain assignment (`fixtures/follows`): setters, promise
 * rejections, a router's error handler and a marker kept in a variable. They are ways the one
 * interpreter follows values, not detectors: the graph just has the edges.
 */
import path from "node:path";
import { routeMap } from "@consentedge/schema";
import { expect, test } from "vitest";
import { analyzed, edgesOf, FIXTURES, nodeOf } from "./helpers.ts";

const follows = path.join(FIXTURES, "follows");
const profile = "src/index.ts#app.post(/profile/:id)";
const save = "src/profile.ts#Profile.save:update:d1:DB.users";

test("the project is valid", async () => {
  const result = await analyzed(follows);
  expect(result.problems).toEqual([]);
  expect(result.issues).toEqual([]);
});

test("what is assigned through a setter reaches the store the class writes to", async () => {
  const { graph } = await analyzed(follows);
  const edges = edgesOf(graph);
  // Through the interface the class implements.
  expect(edges).toContain(`${profile}:body:account -> ${save}.email`);
  // Through Object.assign, from declaration code whose marker was kept in a variable.
  expect(edges).toContain(`src/index.ts#forNewsletter():step:newsletter -> ${save}.day`);
  expect(edges).toContain(
    `${profile}:query:day:newsletter -> src/index.ts#forNewsletter():step:newsletter`,
  );
  expect(nodeOf(graph, `${save}.day`).labels).toEqual(["newsletter"]);
  expect(nodeOf(graph, `${save}.email`).labels).toEqual(["account"]);
});

test("the value a promise rejects with reaches the response its catch handler builds", async () => {
  const { graph } = await analyzed(follows);
  const thrown = "src/index.ts#forNewsletter():throw";
  expect(edgesOf(graph)).toContain(
    `${thrown} -> src/index.ts#app.get(/check).check(readQuery("newsletter","day")).catch():response`,
  );
  expect(nodeOf(graph, thrown).labels).toEqual(["newsletter"]);
});

test("what a route does not catch reaches the router's error handler", async () => {
  const { graph } = await analyzed(follows);
  const answer = "src/index.ts#app.onError():response";
  expect(edgesOf(graph)).toContain(`src/index.ts#forNewsletter():throw -> ${answer}`);
  expect(nodeOf(graph, answer)).toMatchObject({ kind: "output", sink: "response" });
  const map = await routeMap(graph);
  expect(map.routes.map((route) => [route.path, route.declarations])).toEqual([
    ["/check", ["newsletter"]],
    ["/profile/:id", ["account", "newsletter"]],
    ["/strict", ["newsletter"]],
  ]);
});
