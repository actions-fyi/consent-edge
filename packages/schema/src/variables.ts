/**
 * Template variables in policy text: `{{name.path}}` (protocol §4).
 */
import * as v from "valibot";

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
 * scanned for further variables.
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

/** One use of a variable in a text. */
export interface VariableUse {
  name: VariableName;
  /** Offset of the opening `{{` in the text, in UTF-16 code units. */
  offset: number;
}

/** What {@link scanVariables} found. */
export interface VariableScan {
  /** Every well-formed use, in text order. */
  uses: VariableUse[];
  /** Offsets of `{{` that open no well-formed variable. */
  invalid: number[];
}

/**
 * Finds the variables of a text (protocol §4). The grammar:
 *
 * - `{{`, optional spaces or tabs, a variable name, optional spaces or tabs, `}}` is a use.
 * - `\{{` is a literal `{{` and opens nothing.
 * - Any other `{{` is malformed.
 */
export function scanVariables(text: string): VariableScan {
  const uses: VariableUse[] = [];
  const invalid: number[] = [];
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    if (match[0].startsWith("\\")) continue;
    const name = match[1]?.replace(/^[ \t]+|[ \t]+$/g, "");
    if (name !== undefined && isVariableName(name)) uses.push({ name, offset: match.index });
    else invalid.push(match.index);
  }
  return { uses, invalid };
}

/** The result of {@link fillVariables}. */
export interface FilledText {
  /** The text with every known variable filled and every `\{{` turned into `{{`. */
  text: string;
  /** Names used in the text that have no value, in text order, each once. */
  missing: VariableName[];
}

/**
 * Fills the variables of a text in one pass (protocol §4). A variable without a value is left
 * as written and listed in `missing`; malformed `{{` are left as written. Own properties of
 * `values` only.
 */
export function fillVariables(text: string, values: Readonly<Record<string, string>>): FilledText {
  const missing: VariableName[] = [];
  const filled = text.replace(TOKEN_PATTERN, (whole: string, inner: string | undefined) => {
    if (whole.startsWith("\\")) return "{{";
    const name = inner?.replace(/^[ \t]+|[ \t]+$/g, "");
    if (name === undefined || !isVariableName(name)) return whole;
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    if (value === undefined) {
      if (!missing.includes(name)) missing.push(name);
      return whole;
    }
    return value;
  });
  return { text: filled, missing };
}
