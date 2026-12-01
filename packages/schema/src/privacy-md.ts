/**
 * The `PRIVACY.md` format: a Markdown policy with declarations in HTML comments (protocol §3).
 */
import * as v from "valibot";
import { normalizeBlockText } from "./block.ts";
import {
  AddedCategorySchema,
  BASE_CATEGORIES,
  CategoryIdSchema,
  DEFAULT_REQUIRED_CATEGORY,
  type AddedCategory,
} from "./category.ts";
import {
  DataItemSchema,
  declarationDefinition,
  NameSchema,
  type BodyPart,
  type Declaration,
  type Policy,
} from "./declaration.ts";
import { formatDeletionRule, parseDeletionRule, type DeletionRule } from "./deletion.ts";
import { isDuration } from "./duration.ts";
import { DATA_OWNERS, OPERATIONS, type DataOwner, type Operation } from "./enums.ts";
import { isAppSlug, isDeclarationId, type DeclarationId } from "./identifiers.ts";
import { jurisdictionSelectorProblem } from "./jurisdiction.ts";
import { LocaleSchema } from "./locale.ts";
import { hostPatternProblem, namePatternProblem, parseScriptPattern } from "./patterns.ts";
import { validatePolicy, type PolicyIssueCode } from "./policy-validate.ts";
import { PROTOCOL_VERSION } from "./version.ts";
import { zonePatternProblem } from "./zones.ts";

/** The line that opens the policy header comment. */
export const POLICY_MARKER = "<!-- consentedge:policy";
/** The line that opens the comment of a declaration. */
export const DECLARATION_MARKER = "<!-- consentedge:declaration";
/** The line that ends the text block of a declaration. */
export const DECLARATION_END_MARKER = "<!-- /consentedge:declaration -->";
/** The line that closes a header or declaration comment. */
export const COMMENT_END = "-->";

/** Longest `PRIVACY.md` a parser accepts, in characters. */
export const MAX_PRIVACY_MD_LENGTH = 1_000_000;

/** Codes of the syntax errors {@link parsePrivacyMd} reports, beside the {@link PolicyIssueCode}s. */
export const PRIVACY_MD_SYNTAX_CODES = [
  /** The file is longer than {@link MAX_PRIVACY_MD_LENGTH}. */
  "too_long",
  /** There is no policy header. */
  "missing_header",
  /** Text or a declaration stands before the policy header. */
  "header_not_first",
  /** A second policy header. */
  "duplicate_header",
  /** A comment is not closed by a line `-->`. */
  "unterminated_comment",
  /** A declaration's block is not closed by its end marker. */
  "unterminated_declaration",
  /** A declaration or a header opens inside a declaration's block. */
  "nested_marker",
  /** An end marker without an open declaration. */
  "unexpected_end_marker",
  /** A line starts like a consentedge marker but is none. */
  "unknown_marker",
  /** A line in a comment is not `name: value`. */
  "invalid_line",
  /** An attribute name the format does not have. */
  "unknown_attribute",
  /** An attribute that may appear once appears again, or a list names a value twice. */
  "duplicate_attribute",
  /** A required attribute is missing. */
  "missing_attribute",
  /** An attribute's value is malformed. */
  "invalid_value",
] as const;
/** One of {@link PRIVACY_MD_SYNTAX_CODES}. */
export type PrivacyMdSyntaxCode = (typeof PRIVACY_MD_SYNTAX_CODES)[number];

/** An error in a `PRIVACY.md`. */
export interface PrivacyMdIssue {
  code: PrivacyMdSyntaxCode | PolicyIssueCode;
  /** The line the error is on, counted from 1. */
  line: number;
  message: string;
}

/** The result of {@link parsePrivacyMd}. */
export type PrivacyMdResult =
  | {
      ok: true;
      policy: Policy;
      /** The line on which each declaration's comment opens. */
      lines: Record<DeclarationId, number>;
    }
  | { ok: false; issues: PrivacyMdIssue[] };

const ATTRIBUTE_LINE = /^([a-z][a-z-]*):(.*)$/;
const LIST_ATTRIBUTES = [
  "jurisdiction",
  "depends-on",
  "recipients",
  "hosts",
  "scripts",
  "cookies",
  "storage",
  "zones",
] as const;
type ListAttribute = (typeof LIST_ATTRIBUTES)[number];
const SCALAR_ATTRIBUTES = ["id", "revision", "optional", "owner", "category", "retention"] as const;
type ScalarAttribute = (typeof SCALAR_ATTRIBUTES)[number];

interface Attribute {
  name: string;
  value: string;
  line: number;
}

interface TextRun {
  /** Line of the first line of the run. */
  line: number;
  lines: string[];
}

/** The normalised text of a run and the line its first kept line is on. */
function runText(run: TextRun): { text: string; line: number } {
  const leading = run.lines.findIndex((line) => line.trim() !== "");
  return {
    text: normalizeBlockText(run.lines.join("\n")),
    line: run.line + Math.max(leading, 0),
  };
}

function lineOfOffset(text: string, firstLine: number, offset: number): number {
  let line = firstLine;
  for (let index = text.indexOf("\n"); index !== -1 && index < offset;) {
    line += 1;
    index = text.indexOf("\n", index + 1);
  }
  return line;
}

function splitList(value: string): string[] {
  return value.split(",").map((entry) => entry.trim());
}

/**
 * Parses a `PRIVACY.md` (protocol §3) and checks the rules of the policy. Pure: the text in, the
 * policy or every error with its line out.
 *
 * The file is read line by line; lines end with `LF`, `CR LF` or `CR`, and a byte order mark at
 * the start is ignored. Markers are whole lines (trailing spaces and tabs aside, no leading
 * whitespace) and are recognised wherever they stand, also inside a Markdown code block:
 *
 * - `<!-- consentedge:policy`, attribute lines, `-->`: the header, once, before anything else.
 *   Attributes: `app`, `locale`, and any number of `category: <id> = <base category> "<label>"`
 *   lines, the label being optional.
 * - `<!-- consentedge:declaration`, attribute lines, `-->`, the text block,
 *   `<!-- /consentedge:declaration -->`: one declaration. Attributes: `id`, `optional`, `owner`
 *   (needed); `revision` (1 if absent), `category` (needed when optional, otherwise `necessary`
 *   if absent), `retention`; the lists `jurisdiction`, `depends-on`, `recipients`, `hosts`,
 *   `scripts`, `cookies`, `storage`, `zones`, comma-separated and repeatable; any number of
 *   `data: <item> = <operation>, …` lines; and any number of
 *   `deletion: <host | store> <pattern> = <manual | user> "<text>" <link>` lines
 *   (`parseDeletionRule`).
 *
 * In a comment, empty lines and lines starting with `#` are ignored.
 *
 * Everything else is the policy's free text. Text is normalised (`normalizeBlockText`); a run
 * of free text that is empty after that is dropped.
 */
export function parsePrivacyMd(source: string): PrivacyMdResult {
  if (source.length > MAX_PRIVACY_MD_LENGTH) {
    return {
      ok: false,
      issues: [
        {
          code: "too_long",
          line: 1,
          message: `A PRIVACY.md has at most ${MAX_PRIVACY_MD_LENGTH} characters`,
        },
      ],
    };
  }
  const lines = source.replace(/^﻿/, "").split(/\r\n|\r|\n/);
  const issues: PrivacyMdIssue[] = [];
  const issue = (code: PrivacyMdIssue["code"], line: number, message: string): void => {
    issues.push({ code, line, message });
  };

  let header: (HeaderAttributes & { line: number }) | undefined;
  let contentBeforeHeader = false;
  const body: BodyPart[] = [];
  const bodyLines: number[] = [];
  const declarations: Declaration[] = [];
  const declarationLines: Record<DeclarationId, number> = {};
  const textLines = new Map<Declaration, number>();
  /** The line each entry of `declarations` opens on. */
  const openingLines: number[] = [];
  let run: TextRun | undefined;

  const flushRun = (): void => {
    if (!run) return;
    const { text, line } = runText(run);
    run = undefined;
    if (text === "") return;
    if (!header) contentBeforeHeader = true;
    body.push({ text });
    bodyLines.push(line);
  };

  /** Reads attribute lines from `start` to the closing `-->`. Returns the index after it. */
  const readComment = (start: number, attributes: Attribute[]): number => {
    for (let index = start; index < lines.length; index++) {
      const raw = (lines[index] ?? "").trim();
      const line = index + 1;
      if (raw === COMMENT_END) return index + 1;
      if (raw === "" || raw.startsWith("#")) continue;
      const match = ATTRIBUTE_LINE.exec(raw);
      if (!match || raw.includes("-->") || raw.includes("<!--")) {
        issue("invalid_line", line, "Expected a line of the form name: value");
        continue;
      }
      attributes.push({ name: match[1] ?? "", value: (match[2] ?? "").trim(), line });
    }
    issue("unterminated_comment", start, "The comment is not closed by a line -->");
    return lines.length;
  };

  let index = 0;
  while (index < lines.length) {
    const raw = lines[index] ?? "";
    const marker = raw.replace(/[ \t]+$/, "");
    const line = index + 1;

    if (marker === POLICY_MARKER) {
      flushRun();
      const attributes: Attribute[] = [];
      index = readComment(index + 1, attributes);
      if (header) {
        issue("duplicate_header", line, "The policy header appears twice");
        continue;
      }
      if (contentBeforeHeader || declarations.length > 0) {
        issue("header_not_first", line, "The policy header must come before anything else");
      }
      header = { line, ...readHeader(attributes, line, issue) };
      continue;
    }

    if (marker === DECLARATION_MARKER) {
      flushRun();
      if (!header) contentBeforeHeader = true;
      const attributes: Attribute[] = [];
      index = readComment(index + 1, attributes);
      const block: TextRun = { line: index + 1, lines: [] };
      let closed = false;
      while (index < lines.length) {
        const inner = (lines[index] ?? "").replace(/[ \t]+$/, "");
        index += 1;
        if (inner === DECLARATION_END_MARKER) {
          closed = true;
          break;
        }
        if (inner === DECLARATION_MARKER || inner === POLICY_MARKER) {
          issue("nested_marker", index, "A declaration's block cannot contain another marker");
        }
        block.lines.push(inner);
      }
      if (!closed) {
        issue("unterminated_declaration", line, `Expected ${DECLARATION_END_MARKER}`);
      }
      const { text, line: textLine } = runText(block);
      const declaration = readDeclaration(attributes, line, text, issue);
      if (declaration) {
        declarations.push(declaration);
        openingLines.push(line);
        textLines.set(declaration, textLine);
        declarationLines[declaration.id] ??= line;
        body.push({ declaration: declaration.id });
        bodyLines.push(line);
      }
      continue;
    }

    if (marker === DECLARATION_END_MARKER) {
      issue("unexpected_end_marker", line, "No declaration is open here");
    } else if (/^<!--\s*\/?consentedge:/.test(marker)) {
      issue("unknown_marker", line, "Not a consentedge marker");
    } else {
      run ??= { line, lines: [] };
      run.lines.push(raw);
    }
    index += 1;
  }
  flushRun();

  if (!header) {
    issue("missing_header", 1, `Expected ${POLICY_MARKER} at the start`);
  } else if (contentBeforeHeader && !issues.some((entry) => entry.code === "header_not_first")) {
    issue("header_not_first", header.line, "The policy header must come before anything else");
  }
  if (issues.length > 0 || !header) return { ok: false, issues: sortIssues(issues) };

  const validation = validatePolicy({
    v: PROTOCOL_VERSION,
    app: header.app,
    locale: header.locale,
    categories: header.categories,
    body,
    declarations,
  });
  if (validation.ok) return { ok: true, policy: validation.policy, lines: declarationLines };

  for (const found of validation.issues) {
    const declaration = declarations.find((entry) => entry.id === found.declaration);
    let line = header.line;
    if (found.code === "invalid_template" && found.offset !== undefined) {
      if (found.part !== undefined) {
        const part = body[found.part];
        line = lineOfOffset(
          part && "text" in part ? part.text : "",
          bodyLines[found.part] ?? 1,
          found.offset,
        );
      } else if (declaration) {
        line = lineOfOffset(declaration.text, textLines.get(declaration) ?? 1, found.offset);
      }
    } else if (found.code === "duplicate_declaration" && found.declaration !== undefined) {
      const first = declarations.findIndex((entry) => entry.id === found.declaration);
      const second = declarations.findIndex(
        (entry, at) => at > first && entry.id === found.declaration,
      );
      line = openingLines[second] ?? line;
    } else if (found.declaration !== undefined) {
      line = declarationLines[found.declaration] ?? line;
    }
    issue(found.code, line, found.message);
  }
  return { ok: false, issues: sortIssues(issues) };
}

function sortIssues(issues: PrivacyMdIssue[]): PrivacyMdIssue[] {
  return issues.toSorted((a, b) => a.line - b.line);
}

type Report = (code: PrivacyMdIssue["code"], line: number, message: string) => void;

interface HeaderAttributes {
  app?: string;
  locale?: string;
  categories: AddedCategory[];
}

const CATEGORY_LINE = /^([^\s=]+)\s*=\s*([^\s"]+)(?:\s+"([^"]*)")?$/;

function readHeader(attributes: Attribute[], line: number, issue: Report): HeaderAttributes {
  const result: HeaderAttributes = { categories: [] };
  for (const attribute of attributes) {
    if (attribute.name === "category") {
      const match = CATEGORY_LINE.exec(attribute.value);
      const category = {
        id: match?.[1],
        base: match?.[2],
        ...(match?.[3] === undefined ? {} : { label: match[3] }),
      };
      if (!v.is(AddedCategorySchema, category)) {
        issue(
          "invalid_value",
          attribute.line,
          `category: expected <id> = <${BASE_CATEGORIES.join(" | ")}> "<label>"`,
        );
      } else if (result.categories.some((entry) => entry.id === category.id)) {
        issue("duplicate_attribute", attribute.line, "category: a category appears twice");
      } else {
        result.categories.push(category);
      }
    } else if (attribute.name !== "app" && attribute.name !== "locale") {
      issue("unknown_attribute", attribute.line, `The header has no attribute ${attribute.name}`);
    } else if (result[attribute.name] !== undefined) {
      issue("duplicate_attribute", attribute.line, `${attribute.name} appears twice`);
    } else if (attribute.name === "app" && !isAppSlug(attribute.value)) {
      issue("invalid_value", attribute.line, "app: expected an app slug");
    } else if (attribute.name === "locale" && !v.is(LocaleSchema, attribute.value)) {
      issue("invalid_value", attribute.line, "locale: expected a locale such as de or en-GB");
    } else {
      result[attribute.name] = attribute.value;
    }
  }
  const named = new Set(attributes.map((attribute) => attribute.name));
  for (const name of ["app", "locale"]) {
    if (!named.has(name)) issue("missing_attribute", line, `The header needs ${name}`);
  }
  return result;
}

const LIST_CHECKS: Record<ListAttribute, (value: string) => string | null> = {
  jurisdiction: jurisdictionSelectorProblem,
  "depends-on": (value) => (isDeclarationId(value) ? null : "expected declaration IDs"),
  recipients: (value) => (v.is(NameSchema, value) ? null : "expected lowercase names"),
  hosts: hostPatternProblem,
  scripts: (value) => {
    const parsed = parseScriptPattern(value);
    return typeof parsed === "string" ? parsed : null;
  },
  cookies: namePatternProblem,
  storage: namePatternProblem,
  zones: zonePatternProblem,
};

function readDeclaration(
  attributes: Attribute[],
  line: number,
  text: string,
  issue: Report,
): Declaration | undefined {
  let failed = false;
  const fail = (code: PrivacyMdIssue["code"], at: number, message: string): void => {
    failed = true;
    issue(code, at, message);
  };
  const scalars: Partial<Record<ScalarAttribute, string>> = {};
  const lists: Record<ListAttribute, string[]> = {
    jurisdiction: [],
    "depends-on": [],
    recipients: [],
    hosts: [],
    scripts: [],
    cookies: [],
    storage: [],
    zones: [],
  };
  const data: Record<string, Operation[]> = {};
  const deletion: DeletionRule[] = [];

  for (const attribute of attributes) {
    const { name, value } = attribute;
    if (name === "data") {
      const [item, operations, ...rest] = value.split("=").map((part) => part.trim());
      const list = operations === undefined ? [] : splitList(operations);
      if (item === undefined || rest.length > 0 || !v.is(DataItemSchema, item)) {
        fail("invalid_value", attribute.line, "data: expected item = operation, operation");
      } else if (
        list.length === 0 ||
        list.some((operation) => !(OPERATIONS as readonly string[]).includes(operation))
      ) {
        fail(
          "invalid_value",
          attribute.line,
          `data: expected operations of ${OPERATIONS.join(", ")}`,
        );
      } else if (Object.hasOwn(data, item) || new Set(list).size !== list.length) {
        fail("duplicate_attribute", attribute.line, "data: an item or an operation appears twice");
      } else {
        data[item] = list as Operation[];
      }
    } else if (name === "deletion") {
      const rule = parseDeletionRule(value);
      if (typeof rule === "string") {
        fail("invalid_value", attribute.line, `deletion: ${rule}`);
      } else if (
        deletion.some((entry) => entry.kind === rule.kind && entry.pattern === rule.pattern)
      ) {
        fail("duplicate_attribute", attribute.line, "deletion: a target appears twice");
      } else {
        deletion.push(rule);
      }
    } else if ((LIST_ATTRIBUTES as readonly string[]).includes(name)) {
      const key = name as ListAttribute;
      for (const entry of splitList(value)) {
        const problem = entry === "" ? "an entry is empty" : LIST_CHECKS[key](entry);
        if (problem !== null) fail("invalid_value", attribute.line, `${name}: ${problem}`);
        else if (lists[key].includes(entry)) {
          fail("duplicate_attribute", attribute.line, `${name}: an entry appears twice`);
        } else lists[key].push(entry);
      }
    } else if ((SCALAR_ATTRIBUTES as readonly string[]).includes(name)) {
      const key = name as ScalarAttribute;
      if (scalars[key] !== undefined) {
        fail("duplicate_attribute", attribute.line, `${name} appears twice`);
      } else {
        scalars[key] = value;
      }
    } else {
      fail("unknown_attribute", attribute.line, `A declaration has no attribute ${name}`);
    }
  }

  const lineOf = (name: string): number =>
    attributes.find((attribute) => attribute.name === name)?.line ?? line;
  for (const name of ["id", "optional", "owner"] as const) {
    if (scalars[name] === undefined) fail("missing_attribute", line, `A declaration needs ${name}`);
  }
  const { id, optional, owner, category, retention } = scalars;
  const revision = scalars.revision ?? "1";
  if (id !== undefined && !isDeclarationId(id)) {
    fail("invalid_value", lineOf("id"), "id: expected a declaration ID");
  }
  if (!/^[1-9][0-9]{0,8}$/.test(revision)) {
    fail("invalid_value", lineOf("revision"), "revision: expected a whole number from 1");
  }
  if (optional !== undefined && optional !== "true" && optional !== "false") {
    fail("invalid_value", lineOf("optional"), "optional: expected true or false");
  }
  if (owner !== undefined && !(DATA_OWNERS as readonly string[]).includes(owner)) {
    fail("invalid_value", lineOf("owner"), `owner: expected one of ${DATA_OWNERS.join(", ")}`);
  }
  if (category !== undefined && !v.is(CategoryIdSchema, category)) {
    fail("invalid_value", lineOf("category"), "category: expected a category ID");
  }
  if (category === undefined && optional === "true") {
    fail("missing_attribute", line, "An optional declaration needs category");
  }
  if (retention !== undefined && !isDuration(retention)) {
    fail("invalid_value", lineOf("retention"), "retention: expected an ISO 8601 duration");
  }
  if (failed || id === undefined) return undefined;

  return {
    ...declarationDefinition({
      id,
      revision: Number(revision),
      optional: optional === "true",
      owner: owner as DataOwner,
      category: category ?? DEFAULT_REQUIRED_CATEGORY,
      jurisdiction: lists.jurisdiction,
      dependsOn: lists["depends-on"],
      data,
      recipients: lists.recipients,
      hosts: lists.hosts,
      scripts: lists.scripts,
      ...(retention === undefined ? {} : { retention }),
      cookies: lists.cookies,
      storage: lists.storage,
      zones: lists.zones,
      deletion,
    }),
    text,
  };
}

function listLine(name: string, values: readonly string[]): string[] {
  return values.length === 0 ? [] : [`${name}: ${values.join(", ")}`];
}

/**
 * Writes a policy as a `PRIVACY.md` (protocol §3). The declarations are written in canonical
 * order of their lists. `parsePrivacyMd` of the result gives the policy back, provided its texts
 * are normalised and contain no marker lines.
 */
export function formatPrivacyMd(policy: Policy): string {
  const byId = new Map(policy.declarations.map((declaration) => [declaration.id, declaration]));
  const chunks: string[] = [
    [
      POLICY_MARKER,
      `app: ${policy.app}`,
      `locale: ${policy.locale}`,
      ...policy.categories.map(
        (category) =>
          `category: ${category.id} = ${category.base}${
            category.label === undefined ? "" : ` "${category.label}"`
          }`,
      ),
      COMMENT_END,
    ].join("\n"),
  ];
  for (const part of policy.body) {
    if ("text" in part) {
      chunks.push(part.text);
      continue;
    }
    const declaration = byId.get(part.declaration);
    if (!declaration) continue;
    const definition = declarationDefinition(declaration);
    const comment = [
      DECLARATION_MARKER,
      `id: ${definition.id}`,
      `revision: ${definition.revision}`,
      `optional: ${definition.optional}`,
      `owner: ${definition.owner}`,
      `category: ${definition.category}`,
      ...listLine("jurisdiction", definition.jurisdiction),
      ...listLine("depends-on", definition.dependsOn),
      ...Object.entries(definition.data).map(
        ([item, operations]) => `data: ${item} = ${operations.join(", ")}`,
      ),
      ...listLine("recipients", definition.recipients),
      ...listLine("hosts", definition.hosts),
      ...listLine("scripts", definition.scripts),
      ...(definition.retention === undefined ? [] : [`retention: ${definition.retention}`]),
      ...listLine("cookies", definition.cookies),
      ...listLine("storage", definition.storage),
      ...listLine("zones", definition.zones),
      ...definition.deletion.map((rule) => `deletion: ${formatDeletionRule(rule)}`),
      COMMENT_END,
    ].join("\n");
    chunks.push(
      declaration.text === ""
        ? `${comment}\n${DECLARATION_END_MARKER}`
        : `${comment}\n\n${declaration.text}\n\n${DECLARATION_END_MARKER}`,
    );
  }
  return `${chunks.join("\n\n")}\n`;
}
