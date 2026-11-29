import { expect, test } from "vitest";
import { resolveVariables } from "../src/index.ts";

test("replaces variables, with or without spaces in the braces", () => {
  expect(
    resolveVariables("{{controller.name}} and {{ controller.name }}.", {
      "controller.name": "Example GmbH",
    }),
  ).toEqual({ text: "Example GmbH and Example GmbH.", unresolved: [] });
});

test("reports an unknown variable with line and column and leaves it in place", () => {
  expect(resolveVariables("One\nTwo {{missing}} three\n", {})).toEqual({
    text: "One\nTwo {{missing}} three\n",
    unresolved: [{ name: "missing", line: 2, column: 5 }],
  });
});

test("inserted values are not scanned again", () => {
  expect(resolveVariables("{{a}}", { a: "{{b}}", b: "x" })).toEqual({
    text: "{{b}}",
    unresolved: [],
  });
});

test("names from the prototype are not variables", () => {
  expect(resolveVariables("{{constructor}}", {}).unresolved).toHaveLength(1);
});

test("single braces and text without variables are left alone", () => {
  expect(resolveVariables("{a} and }} and {{", { a: "x" })).toEqual({
    text: "{a} and }} and {{",
    unresolved: [],
  });
});
