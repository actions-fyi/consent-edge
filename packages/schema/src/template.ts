/**
 * The template language of policy text: variables and conditional blocks (protocol §4).
 */
import * as v from "valibot";
import {
  isJurisdictionSelector,
  matchesJurisdiction,
  type Jurisdiction,
  type JurisdictionSelector,
} from "./jurisdiction.ts";

const NAME = "[a-z][a-z0-9_]*(?:\\.[a-z][a-z0-9_]*)*";
const NAME_PATTERN = new RegExp(`^${NAME}$`);
const TOKEN_PATTERN = /\\\{\{|\{\{([^{}]*)\}\}|\{\{/g;

/** Longest variable name, in characters. */
export const MAX_VARIABLE_NAME_LENGTH = 128;
/** Longest variable value, in characters. */
export const MAX_VARIABLE_VALUE_LENGTH = 2000;

/** A variable name: dot-separated lowercase segments, e.g. `contact.name`. */
export type VariableName = string;

/** True for a variable name: segments of `[a-z][a-z0-9_]*` joined by `.`, at most 128 characters. */
export function isVariableName(value: unknown): value is VariableName {
  return (
    typeof value === "string" &&
    value.length <= MAX_VARIABLE_NAME_LENGTH &&
    NAME_PATTERN.test(value)
  );
}

/** Valibot schema for a variable name (protocol §4). */
export const VariableNameSchema = v.pipe(
  v.string(),
  v.check((value: string) => isVariableName(value), "Expected a variable name"),
);

/**
 * Valibot schema for the values of variables: name to text. A value has at most 2000 characters
 * and no control characters other than `LF`. Values are inserted as they are; they are not
 * scanned for further variables or conditions.
 */
export const VariableValuesSchema = v.record(
  VariableNameSchema,
  v.pipe(
    v.string(),
    v.maxLength(MAX_VARIABLE_VALUE_LENGTH),
    // oxlint-disable-next-line no-control-regex
    v.regex(/^[^\u0000-\u0009\u000B-\u001F\u007F]*$/, "Expected text without control characters"),
  ),
);
/** The values of variables, by name. */
export type VariableValues = v.InferOutput<typeof VariableValuesSchema>;

/** What is wrong with a tag. */
export const TEMPLATE_ISSUE_CODES = [
  /** `{{` that opens no well-formed tag. */
  "malformed_tag",
  /** A condition on something other than `jurisdiction`, or without a selector. */
  "invalid_condition",
  /** A condition names something that is not a jurisdiction selector. */
  "invalid_selector",
  /** A condition opens inside another one. */
  "nested_condition",
  /** `{{else}}` outside a condition, or a second one. */
  "unexpected_else",
  /** A closing tag without its opening tag. */
  "unexpected_close",
  /** A condition that is not closed. */
  "unclosed_condition",
] as const;
/** One of {@link TEMPLATE_ISSUE_CODES}. */
export type TemplateIssueCode = (typeof TEMPLATE_ISSUE_CODES)[number];

/** A malformed tag in a text. */
export interface TemplateIssue {
  code: TemplateIssueCode;
  /** Offset of the tag's `{{` in the text, in UTF-16 code units. */
  offset: number;
}

/** A run of literal text and variables. */
export type TemplatePart = { text: string } | { variable: VariableName; raw: string };

/** One node of a parsed template. */
export type TemplateNode =
  | TemplatePart
  | {
      /** `if`: shown where a selector covers the jurisdiction. `unless`: shown where none does. */
      condition: "if" | "unless";
      selectors: JurisdictionSelector[];
      body: TemplatePart[];
      otherwise: TemplatePart[];
    };

/** The result of {@link parseTemplate}. */
export interface ParsedTemplate {
  nodes: TemplateNode[];
  issues: TemplateIssue[];
}

type Tag =
  | { kind: "variable"; name: VariableName }
  | { kind: "open"; condition: "if" | "unless"; selectors: string[] }
  | { kind: "else" }
  | { kind: "close"; condition: "if" | "unless" }
  | { kind: "issue"; code: TemplateIssueCode };

function readTag(inner: string | undefined): Tag {
  if (inner === undefined) return { kind: "issue", code: "malformed_tag" };
  const content = inner.replace(/^[ \t]+|[ \t]+$/g, "");
  if (isVariableName(content) && content !== "else") return { kind: "variable", name: content };
  if (content === "else") return { kind: "else" };
  if (content === "/if" || content === "/unless") {
    return { kind: "close", condition: content === "/if" ? "if" : "unless" };
  }
  const open = /^#(if|unless)(?:[ \t]+(.*))?$/.exec(content);
  if (!open) return { kind: "issue", code: "malformed_tag" };
  const [subject, ...rest] = (open[2] ?? "").split(/[ \t,]+/).filter((word) => word !== "");
  if (subject !== "jurisdiction" || rest.length === 0) {
    return { kind: "issue", code: "invalid_condition" };
  }
  if (!rest.every((selector) => isJurisdictionSelector(selector))) {
    return { kind: "issue", code: "invalid_selector" };
  }
  return { kind: "open", condition: open[1] === "if" ? "if" : "unless", selectors: rest };
}

/**
 * Parses a text of the template language (protocol §4). The tags:
 *
 * - `{{name.path}}`: a variable. Spaces and tabs inside the braces are ignored. `else` is not a
 *   variable name.
 * - `{{#if jurisdiction A, B}}` … `{{else}}` … `{{/if}}`: the first part is kept where one of the
 *   selectors covers the visitor's jurisdiction, the second (optional) part elsewhere.
 * - `{{#unless jurisdiction A, B}}` … `{{else}}` … `{{/unless}}`: the reverse.
 * - `\{{` is a literal `{{` and opens nothing.
 *
 * Selectors are separated by commas, spaces or tabs. Conditions do not nest. A tag of a condition
 * that stands alone on its line takes the line with it, so that it leaves no empty line behind.
 * Any other `{{` is malformed and stays in the text as written.
 */
export function parseTemplate(text: string): ParsedTemplate {
  const nodes: TemplateNode[] = [];
  const issues: TemplateIssue[] = [];
  let block: Extract<TemplateNode, { condition: string }> | undefined;
  let blockOffset = 0;
  let inElse = false;
  let cursor = 0;

  const target = (): TemplatePart[] =>
    block ? (inElse ? block.otherwise : block.body) : (nodes as TemplatePart[]);
  const literal = (value: string): void => {
    if (value !== "") target().push({ text: value });
  };

  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const start = match.index;
    const end = start + match[0].length;
    if (match[0].startsWith("\\")) {
      literal(`${text.slice(cursor, start)}{{`);
      cursor = end;
      continue;
    }
    const tag = readTag(match[1]);
    if (tag.kind === "variable") {
      literal(text.slice(cursor, start));
      target().push({ variable: tag.name, raw: match[0] });
      cursor = end;
      continue;
    }
    let code: TemplateIssueCode | undefined;
    if (tag.kind === "issue") code = tag.code;
    else if (tag.kind === "open" && block) code = "nested_condition";
    else if (tag.kind === "else" && (!block || inElse)) code = "unexpected_else";
    else if (tag.kind === "close" && block?.condition !== tag.condition) code = "unexpected_close";
    if (code !== undefined) {
      issues.push({ code, offset: start });
      continue;
    }

    // A condition tag alone on its line takes the whole line.
    const lineStart = text.lastIndexOf("\n", start - 1) + 1;
    const newline = text.indexOf("\n", end);
    const lineEnd = newline === -1 ? text.length : newline;
    const alone =
      lineStart >= cursor &&
      /^[ \t]*$/.test(text.slice(lineStart, start)) &&
      /^[ \t]*$/.test(text.slice(end, lineEnd));
    literal(text.slice(cursor, alone ? lineStart : start));
    cursor = alone ? Math.min(lineEnd + 1, text.length) : end;

    if (tag.kind === "open") {
      block = { condition: tag.condition, selectors: tag.selectors, body: [], otherwise: [] };
      blockOffset = start;
      inElse = false;
    } else if (tag.kind === "else") {
      inElse = true;
    } else if (block) {
      nodes.push(block);
      block = undefined;
      inElse = false;
    }
  }
  if (block) {
    issues.push({ code: "unclosed_condition", offset: blockOffset });
    nodes.push(block);
    block = undefined;
  }
  literal(text.slice(cursor));
  return { nodes, issues: issues.toSorted((a, b) => a.offset - b.offset) };
}

function parts(nodes: readonly TemplateNode[]): TemplatePart[] {
  return nodes.flatMap((node) => ("condition" in node ? [...node.body, ...node.otherwise] : node));
}

/** The variables a text uses, in every branch, each once, sorted. */
export function templateVariables(text: string): VariableName[] {
  const names = new Set<VariableName>();
  for (const part of parts(parseTemplate(text).nodes)) {
    if ("variable" in part) names.add(part.variable);
  }
  return [...names].toSorted();
}

/** True when a text has a conditional block. */
export function hasConditions(text: string): boolean {
  return parseTemplate(text).nodes.some((node) => "condition" in node);
}

/** What a text is rendered with. */
export interface TemplateContext {
  /** The values of the variables. Own properties only. */
  variables: Readonly<Record<string, string>>;
  /** The visitor's jurisdiction, for the conditions. */
  jurisdiction: Jurisdiction;
}

/** The result of {@link renderTemplate}. */
export interface RenderedText {
  /** The text with the conditions decided, the variables filled and `\{{` turned into `{{`. */
  text: string;
  /** Variables of the kept branches that have no value, in text order, each once. */
  missing: VariableName[];
}

/**
 * Renders a text of the template language in one pass (protocol §4). Each condition keeps the
 * branch that applies in the jurisdiction. A variable without a value is left as written and
 * listed in `missing`; malformed tags are left as written. Where a condition was decided, runs
 * of more than one empty line are reduced to one.
 */
export function renderTemplate(text: string, context: TemplateContext): RenderedText {
  const { nodes } = parseTemplate(text);
  const missing: VariableName[] = [];
  let conditional = false;
  const write = (part: TemplatePart): string => {
    if ("text" in part) return part.text;
    const value = Object.hasOwn(context.variables, part.variable)
      ? context.variables[part.variable]
      : undefined;
    if (value !== undefined) return value;
    if (!missing.includes(part.variable)) missing.push(part.variable);
    return part.raw;
  };
  let rendered = "";
  for (const node of nodes) {
    if (!("condition" in node)) {
      rendered += write(node);
      continue;
    }
    conditional = true;
    const covered = matchesJurisdiction(node.selectors, context.jurisdiction);
    const kept = covered === (node.condition === "if") ? node.body : node.otherwise;
    for (const part of kept) rendered += write(part);
  }
  return { text: conditional ? rendered.replace(/\n{3,}/g, "\n\n") : rendered, missing };
}
