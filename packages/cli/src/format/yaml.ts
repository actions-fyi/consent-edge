/**
 * Reading one YAML declaration file: parse, validate against a Valibot schema, and map every
 * problem to a line.
 */
import * as v from "valibot";
import {
  isMap,
  isNode,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
  type Document,
  type Node,
  type YAMLMap,
} from "yaml";
import type { Diagnostic, Position } from "../diagnostics.ts";

/** A parsed YAML file that can say where a member is. */
export interface YamlSource {
  /** Path of the file, relative to the project root. */
  readonly file: string;
  /** The file's content as plain data. */
  readonly data: unknown;
  /**
   * The position of the member at `path`, or of its nearest existing ancestor. In a mapping, as
   * many leading string segments as possible are joined with `.` to find a key, so that paths
   * written with dots (`items.repo.summary`) find keys that contain dots (`repo.summary`).
   */
  locate(path: readonly (string | number)[]): Position;
}

/** The outcome of {@link parseYaml}. */
export type YamlResult =
  | { ok: true; source: YamlSource }
  | { ok: false; diagnostics: Diagnostic[] };

/** The entry of a mapping whose key is the longest joinable prefix of `path`. */
function findEntry(
  map: YAMLMap,
  path: readonly (string | number)[],
): { key: Node; value: Node | null; consumed: number } | undefined {
  for (let length = path.length; length > 0; length--) {
    const name = path.slice(0, length).join(".");
    for (const pair of map.items) {
      if (isScalar(pair.key) && String(pair.key.value) === name) {
        return { key: pair.key, value: isNode(pair.value) ? pair.value : null, consumed: length };
      }
    }
  }
  return undefined;
}

function locateIn(
  document: Document,
  counter: LineCounter,
  path: readonly (string | number)[],
): Position {
  let node: Node | null = document.contents;
  let offset = node?.range?.[0] ?? 0;
  let rest = [...path];
  while (rest.length > 0 && node) {
    if (isMap(node)) {
      const entry = findEntry(node, rest);
      if (!entry) break;
      offset = entry.key.range?.[0] ?? offset;
      node = entry.value;
      rest = rest.slice(entry.consumed);
    } else if (isSeq(node)) {
      const index = Number(rest[0]);
      const item: unknown = Number.isInteger(index) ? node.items[index] : undefined;
      if (!isNode(item)) break;
      offset = item.range?.[0] ?? offset;
      node = item;
      rest = rest.slice(1);
    } else {
      break;
    }
  }
  const position = counter.linePos(offset);
  return { line: position.line, column: position.col };
}

/** Parses YAML text. Syntax errors, duplicate keys and multiple documents are diagnostics. */
export function parseYaml(file: string, text: string): YamlResult {
  const counter = new LineCounter();
  const document = parseDocument(text, {
    lineCounter: counter,
    prettyErrors: false,
    uniqueKeys: true,
    merge: false,
  });
  if (document.errors.length > 0) {
    return {
      ok: false,
      diagnostics: document.errors.map((error) => {
        const position = counter.linePos(error.pos[0]);
        return {
          severity: "error",
          code: "yaml_syntax",
          file,
          line: position.line,
          column: position.col,
          message: error.message,
        };
      }),
    };
  }
  return {
    ok: true,
    source: {
      file,
      data: document.toJS() as unknown,
      locate: (path) => locateIn(document, counter, path),
    },
  };
}

/** The outcome of {@link validateYaml}. */
export type Validated<T> = { ok: true; value: T } | { ok: false; diagnostics: Diagnostic[] };

function issueMessage(issue: v.BaseIssue<unknown>, path: readonly (string | number)[]): string {
  const last = path.at(-1);
  if (last !== undefined && issue.type === "strict_object" && issue.expected === "never") {
    return `Unknown member "${last}"`;
  }
  if (last !== undefined && issue.received === "undefined") return `Missing member "${last}"`;
  return path.length > 0 ? `${path.join(".")}: ${issue.message}` : issue.message;
}

function pathOf(issue: v.BaseIssue<unknown>): (string | number)[] {
  return (issue.path ?? []).map((item) => item.key as string | number);
}

/**
 * A union's issue says only "expected A or B". When the value got into one of the alternatives
 * and failed deeper inside, those deeper issues say what is wrong, so they replace it.
 */
function flatten(
  issue: v.BaseIssue<unknown>,
  parent: readonly (string | number)[] = [],
): { issue: v.BaseIssue<unknown>; path: (string | number)[] }[] {
  const path = [...parent, ...pathOf(issue)];
  const inner = (issue.type === "union" ? (issue.issues ?? []) : []).filter(
    (candidate) => candidate.path !== undefined,
  );
  if (inner.length === 0) return [{ issue, path }];
  return inner.flatMap((candidate) => flatten(candidate, path));
}

/** Validates a parsed file against a schema. Every issue becomes a diagnostic with its line. */
export function validateYaml<const TSchema extends v.GenericSchema>(
  source: YamlSource,
  schema: TSchema,
): Validated<v.InferOutput<TSchema>> {
  const parsed = v.safeParse(schema, source.data);
  if (parsed.success) return { ok: true, value: parsed.output };
  return {
    ok: false,
    diagnostics: parsed.issues
      .flatMap((top) => flatten(top))
      .map(({ issue, path }) => {
        const position = source.locate(path);
        return {
          severity: "error",
          code: "schema",
          file: source.file,
          line: position.line,
          column: position.column,
          message: issueMessage(issue, path),
        };
      }),
  };
}
