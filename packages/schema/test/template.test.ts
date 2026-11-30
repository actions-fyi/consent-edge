import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  hasConditions,
  isVariableName,
  parseTemplate,
  renderTemplate,
  templateVariables,
  VariableValuesSchema,
} from "../src/index.ts";
import { DE, JP, UNKNOWN, US_CA } from "./fixtures.ts";

const none = { variables: {}, jurisdiction: DE };

describe("variables (§4)", () => {
  test("names are dot-separated lowercase segments", () => {
    for (const good of ["contact", "contact.name", "a1.b_2"]) {
      expect(isVariableName(good)).toBe(true);
    }
    for (const bad of ["", "Contact", "contact.", ".a", "a..b", "1a", "a-b", "x".repeat(129)]) {
      expect(isVariableName(bad)).toBe(false);
    }
  });

  test("values are text without control characters, at most 2000 characters", () => {
    expect(v.is(VariableValuesSchema, { "contact.name": "Ada\nLovelace" })).toBe(true);
    expect(v.is(VariableValuesSchema, { "contact.name": "a\tb" })).toBe(false);
    expect(v.is(VariableValuesSchema, { "contact.name": "x".repeat(2001) })).toBe(false);
    expect(v.is(VariableValuesSchema, { "Contact Name": "Ada" })).toBe(false);
  });

  test("are listed once, sorted, from every branch", () => {
    const text = "{{b.x}} {{ a }} {{b.x}} {{#if jurisdiction EU}}{{c}}{{else}}{{d}}{{/if}} \\{{e}}";
    expect(templateVariables(text)).toEqual(["a", "b.x", "c", "d"]);
  });

  test("are filled in one pass; a value is not scanned again", () => {
    const rendered = renderTemplate("{{a}} and {{ b }}", {
      variables: { a: "{{b}}", b: "B" },
      jurisdiction: DE,
    });
    expect(rendered).toEqual({ text: "{{b}} and B", missing: [] });
  });

  test("a missing variable is reported and left as written, never emptied", () => {
    const rendered = renderTemplate("{{a}} {{b}} {{a}}", {
      variables: { b: "B" },
      jurisdiction: DE,
    });
    expect(rendered).toEqual({ text: "{{a}} B {{a}}", missing: ["a"] });
  });

  test("only own properties are values", () => {
    const rendered = renderTemplate("{{constructor}} {{valueof}}", none);
    expect(rendered.missing).toEqual(["constructor", "valueof"]);
  });

  test("an escaped opening is literal", () => {
    expect(renderTemplate("\\{{a}}", none)).toEqual({ text: "{{a}}", missing: [] });
    expect(parseTemplate("\\{{a}}").issues).toEqual([]);
  });
});

describe("conditional blocks (§4)", () => {
  const text = [
    "Intro.",
    "",
    "{{#if jurisdiction EU, US-CA}}",
    "For Europe and California.",
    "{{else}}",
    "For everywhere else.",
    "{{/if}}",
    "",
    "Outro.",
  ].join("\n");

  test("keep the branch that applies in the jurisdiction", () => {
    expect(renderTemplate(text, { variables: {}, jurisdiction: DE }).text).toBe(
      "Intro.\n\nFor Europe and California.\n\nOutro.",
    );
    expect(renderTemplate(text, { variables: {}, jurisdiction: US_CA }).text).toBe(
      "Intro.\n\nFor Europe and California.\n\nOutro.",
    );
    expect(renderTemplate(text, { variables: {}, jurisdiction: JP }).text).toBe(
      "Intro.\n\nFor everywhere else.\n\nOutro.",
    );
  });

  test("an unknown location reads as the European Union", () => {
    expect(renderTemplate(text, { variables: {}, jurisdiction: UNKNOWN }).text).toContain(
      "For Europe and California.",
    );
  });

  test("unless is the reverse, and else is optional", () => {
    const unless = "A{{#unless jurisdiction EU}} outside{{/unless}} B";
    expect(renderTemplate(unless, { variables: {}, jurisdiction: JP }).text).toBe("A outside B");
    expect(renderTemplate(unless, { variables: {}, jurisdiction: DE }).text).toBe("A B");
  });

  test("a tag alone on its line takes the line; an inline tag takes only itself", () => {
    expect(renderTemplate("a\n  {{#if jurisdiction EU}}  \nb\n{{/if}}\nc", none).text).toBe(
      "a\nb\nc",
    );
    expect(renderTemplate("a {{#if jurisdiction EU}}b{{/if}} c", none).text).toBe("a b c");
  });

  test("a block that is dropped leaves one empty line, not three", () => {
    const dropped = "A\n\n{{#if jurisdiction JP}}\nB\n{{/if}}\n\nC";
    expect(renderTemplate(dropped, none).text).toBe("A\n\nC");
  });

  test("only variables of the kept branch are needed", () => {
    const branches = "{{#if jurisdiction EU}}{{eu.contact}}{{else}}{{world.contact}}{{/if}}";
    expect(renderTemplate(branches, none).missing).toEqual(["eu.contact"]);
    expect(renderTemplate(branches, { variables: {}, jurisdiction: JP }).missing).toEqual([
      "world.contact",
    ]);
  });

  test("selectors are separated by commas, spaces or tabs", () => {
    const { nodes, issues } = parseTemplate("{{ #if jurisdiction EU,US-CA\tJP }}x{{/if}}");
    expect(issues).toEqual([]);
    expect(nodes).toEqual([
      { condition: "if", selectors: ["EU", "US-CA", "JP"], body: [{ text: "x" }], otherwise: [] },
    ]);
    expect(hasConditions("{{#if jurisdiction EU}}x{{/if}}")).toBe(true);
    expect(hasConditions("{{a}}")).toBe(false);
  });

  test.each<[string, string, number]>([
    ["{{", "malformed_tag", 0],
    ["a {{ b", "malformed_tag", 2],
    ["{{Not A Name}}", "malformed_tag", 0],
    ["{{#if}}x{{/if}}", "invalid_condition", 0],
    ["{{#if jurisdiction}}x{{/if}}", "invalid_condition", 0],
    ["{{#if locale de}}x{{/if}}", "invalid_condition", 0],
    ["{{#if jurisdiction europe}}x{{/if}}", "invalid_selector", 0],
    ["{{#if jurisdiction UK}}x{{/if}}", "invalid_selector", 0],
    ["{{#if jurisdiction EU}}{{#if jurisdiction DE}}x{{/if}}{{/if}}", "nested_condition", 23],
    ["x{{else}}", "unexpected_else", 1],
    ["{{#if jurisdiction EU}}a{{else}}b{{else}}c{{/if}}", "unexpected_else", 33],
    ["x{{/if}}", "unexpected_close", 1],
    ["{{#if jurisdiction EU}}x{{/unless}}{{/if}}", "unexpected_close", 24],
    ["a\n{{#unless jurisdiction EU}}x", "unclosed_condition", 2],
  ])("%j reports %s at %i", (source, code, offset) => {
    expect(parseTemplate(source).issues[0]).toEqual({ code, offset });
  });

  test("malformed tags stay in the text as written", () => {
    expect(renderTemplate("a {{ b", none).text).toBe("a {{ b");
    expect(renderTemplate("x{{else}}y", none).text).toBe("x{{else}}y");
  });
});
