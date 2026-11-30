/** The decorator and wrapper forms of declaration code (`fixtures/forms`). */
import path from "node:path";
import { expect, test } from "vitest";
import { analyzed, edgesOf, FIXTURES } from "./helpers.ts";

const forms = path.join(FIXTURES, "forms");
const name = "src/index.ts#fetch:query:name:account";

test("the project is valid", async () => {
  const result = await analyzed(forms);
  expect(result.problems).toEqual([]);
  expect(result.issues).toEqual([]);
});

test("every form is a step labelled with its declaration and what leads into it", async () => {
  const { graph } = await analyzed(forms);
  expect(graph.nodes.filter((node) => node.kind === "step").map((node) => node.id)).toEqual([
    "src/index.ts#fetch:combine",
    // The decorator on two members.
    "src/steps.ts#Digest.build:step:newsletter",
    "src/steps.ts#Digest.chained:step:newsletter",
    // The wrapper around an arrow function, a function expression and a declared function.
    "src/steps.ts#greet:step:newsletter",
    "src/steps.ts#send:step:newsletter",
    "src/steps.ts#shorten:step:newsletter",
  ]);
  for (const node of graph.nodes.filter((entry) => entry.id.includes(":step:"))) {
    expect(node.labels).toEqual(["account", "newsletter"]);
  }
});

test("arguments lead into a step in both forms", async () => {
  const edges = edgesOf((await analyzed(forms)).graph);
  expect(edges).toContain(`${name} -> src/steps.ts#greet:step:newsletter`);
  expect(edges).toContain(`${name} -> src/steps.ts#Digest.chained:step:newsletter`);
});

test("a member without a marker is followed into the member with one", async () => {
  const edges = edgesOf((await analyzed(forms)).graph);
  expect(edges).toContain(`${name} -> src/steps.ts#Digest.build:step:newsletter`);
  expect(edges).toContain(
    "src/steps.ts#Digest.build:step:newsletter -> src/index.ts#fetch:combine",
  );
});

test("the result of one step leads into the next", async () => {
  const edges = edgesOf((await analyzed(forms)).graph);
  expect(edges).toContain(
    "src/steps.ts#greet:step:newsletter -> src/steps.ts#shorten:step:newsletter",
  );
  expect(edges).toContain(
    "src/steps.ts#shorten:step:newsletter -> src/steps.ts#send:step:newsletter",
  );
  // Declaration code that calls declaration code and opens the result.
  expect(edges).toContain(
    "src/steps.ts#greet:step:newsletter -> src/steps.ts#Digest.chained:step:newsletter",
  );
});

test("outbound inside a wrapped function belongs to its step", async () => {
  const edges = edgesOf((await analyzed(forms)).graph);
  expect(edges).toContain(
    "src/steps.ts#send:step:newsletter -> src/steps.ts#send:outbound:mail.example",
  );
  expect(edges).toContain(
    "src/steps.ts#send:external:mail.example -> src/steps.ts#send:step:newsletter",
  );
});

test("an app without a router has one entry for everything", async () => {
  const { graph } = await analyzed(forms);
  expect(graph.entries).toEqual([
    {
      kind: "api",
      method: "ALL",
      path: "/*",
      inputs: [name, "src/steps.ts#send:external:mail.example"],
      runs: [],
    },
  ]);
});
