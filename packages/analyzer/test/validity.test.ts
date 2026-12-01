/**
 * Validity failures. Each overlay of `fixtures/invalid` breaks one rule of protocol §13; the
 * analyzer only builds the graph, and `validateGraph` reports the rule.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { entryKey } from "@consentedge/schema";
import { expect, test } from "vitest";
import { analyzed, fixture, nodeOf } from "./helpers.ts";

const signup = "src/routes.ts#app.post(/signup)";
const show = "src/routes.ts#app.get(/users/:id)";
const newsletter = "src/routes.ts#app.post(/newsletter/:id)";
const home = "src/routes.ts#app.get(/)";
const deliver = "src/newsletter.ts#Mailer.deliver";
const track = "src/tracking.ts#track";

/** Each overlay and the issues of its graph, as `code node [from] [label]`. */
const CASES: Record<string, string[]> = {
  "raw-request": [
    `unlabelled ${signup}:raw:body`,
    `input_around_sdk ${signup}:raw:body`,
    `unlabelled ${signup}:raw:headers`,
    `input_around_sdk ${signup}:raw:headers`,
    // The handler answers with what it read: a response it builds by itself is an output.
    `unlabelled ${signup}:response`,
  ],
  "raw-env": [`unlabelled ${show}:raw:store:env:DB`, `input_around_sdk ${show}:raw:store:env:DB`],
  "bare-fetch": [
    `unlabelled ${deliver}:raw:external:mailer.example`,
    `input_around_sdk ${deliver}:raw:external:mailer.example`,
  ],
  "unknown-label": [
    `unknown_label ${home}:cookies:_perf_id:tracking tracking`,
    "unknown_label src/tracking.ts#recordView:insert:d1:DB.page_views.path tracking",
    "unknown_label src/tracking.ts#recordView:insert:d1:DB.page_views.seen_at tracking",
    "unknown_label src/tracking.ts#recordView:insert:d1:DB.page_views.user_id tracking",
    `unknown_label ${track}:step:performance-tracking tracking`,
  ],
  "non-literal-id": [`unlabelled ${home}:cookies:_perf_id:?`],
  "dynamic-call": [
    `unlabelled ${newsletter}:dynamic:composers[kind]`,
    `label_dropped ${newsletter}:dynamic:composers[kind] ${newsletter}:get:kv:CACHE/edition: catalogue`,
    `label_dropped ${newsletter}:dynamic:composers[kind] ${newsletter}:where:d1:DB.users account`,
  ],
  // The measurement on a route outside the zones of its declaration.
  "outside-zone": ["outside_zone GET /pricing performance-tracking"],
  "untracked-write": [
    `unlabelled ${show}:write:note`,
    `label_dropped ${show}:write:note ${show}:where:d1:DB.users account`,
  ],
  "console-log": [
    `unlabelled ${track}:console.log`,
    `label_dropped ${track}:console.log ${track}:step:performance-tracking performance-tracking`,
  ],
};

/** The overlays the analyzer itself reports a problem for, beside the issues of the graph. */
const PROBLEMS: Record<string, string[]> = { "untracked-write": ["untracked_write"] };

test.each(Object.entries(CASES))("%s", async (name, expected) => {
  const result = await analyzed(await fixture("clean", `invalid/${name}`));
  expect(result.problems.map((problem) => problem.code)).toEqual(PROBLEMS[name] ?? []);
  expect(
    result.issues.map((issue) =>
      [issue.code, issue.node ?? issue.entry, issue.from, issue.label]
        .filter((part) => part !== undefined)
        .join(" "),
    ),
  ).toEqual(expected);
});

test("an input read around the SDK says from where, and is part of its entry", async () => {
  const root = await fixture("clean", "invalid/raw-request");
  const { graph, locations } = await analyzed(root);
  expect(nodeOf(graph, `${signup}:raw:body`)).toEqual({
    kind: "input",
    id: `${signup}:raw:body`,
    labels: [],
    at: signup,
    source: "body",
    sdk: false,
  });
  expect(graph.entries.find((entry) => entryKey(entry) === "POST /signup")?.inputs).toEqual([
    `${signup}:body:account`,
    `${signup}:raw:body`,
    `${signup}:raw:headers`,
  ]);
  // The location names the line of the read, for messages. It is not part of the graph.
  const source = await readFile(path.join(root, "src/routes.ts"), "utf8");
  const line = source.split("\n").findIndex((text) => text.includes("c.req.json()")) + 1;
  expect(locations[`${signup}:raw:body`]).toMatchObject({ file: "src/routes.ts", line });
});

test("a binding of env read directly names the binding", async () => {
  const { graph } = await analyzed(await fixture("clean", "invalid/raw-env"));
  expect(nodeOf(graph, `${show}:raw:store:env:DB`)).toMatchObject({
    source: "store",
    name: "env:DB",
    sdk: false,
  });
});

test("the global fetch is an input around the SDK and a way out for what is passed to it", async () => {
  const { graph } = await analyzed(await fixture("clean", "invalid/bare-fetch"));
  expect(nodeOf(graph, `${deliver}:raw:external:mailer.example`)).toMatchObject({
    source: "external",
    name: "mailer.example",
    sdk: false,
  });
  expect(nodeOf(graph, `${deliver}:fetch:mailer.example`)).toMatchObject({
    kind: "output",
    sink: "host",
    target: "mailer.example",
    labels: ["account", "catalogue", "newsletter"],
  });
});

test("a call that cannot be followed is a node without a label; nothing behind it is guessed", async () => {
  const { graph, locations } = await analyzed(await fixture("clean", "invalid/dynamic-call"));
  const id = `${newsletter}:dynamic:composers[kind]`;
  expect(nodeOf(graph, id)).toEqual({ kind: "step", id, labels: [], at: newsletter });
  expect(locations[id]?.note).toBe("A call through a computed member cannot be followed");
  // The step it might have called is not in the graph: the analysis did not go there.
  expect(graph.nodes.some((node) => node.id === "src/newsletter.ts#compose:step:newsletter")).toBe(
    false,
  );
  // What comes out of the call keeps flowing, without a label of its own.
  expect(nodeOf(graph, `${newsletter}:send:queue:JOBS`).labels).toEqual(["newsletter"]);
});

test("a declaration ID that is not a string literal leaves the input without a label", async () => {
  const { graph, locations } = await analyzed(await fixture("clean", "invalid/non-literal-id"));
  expect(nodeOf(graph, `${home}:cookies:_perf_id:?`).labels).toEqual([]);
  expect(locations[`${home}:cookies:_perf_id:?`]?.note).toBe(
    "The declaration ID is not a string literal",
  );
});
