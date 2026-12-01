/**
 * The policy editor's logic (protocol §3, §5): a `PRIVACY.md` as text, a declaration as the
 * fields of a form, and the two kept in step. Every rule is the schema package's: a change made
 * in the form is written back with `formatPrivacyMd` and read again with `parsePrivacyMd`, so
 * the form can only say what the parser says.
 */
import {
  COMMENT_END,
  comparePolicies,
  DECLARATION_END_MARKER,
  DECLARATION_MARKER,
  formatPrivacyMd,
  parsePrivacyMd,
  POLICY_MARKER,
} from "@consentedge/schema";
import type {
  AddedCategory,
  DataOwner,
  Declaration,
  DeletionMethod,
  DeletionRule,
  HoldingTargetKind,
  Operation,
  Policy,
  PolicyComparison,
  PrivacyMdIssue,
  PrivacyMdResult,
} from "@consentedge/schema";

/** One data item of a declaration with what is done with it. */
export interface DataRow {
  item: string;
  operations: Operation[];
}

/**
 * One deletion rule of a declaration as the form holds it (protocol §3, "Deletion"): for the
 * hosts or stores the pattern matches, who deletes and what they are told.
 */
export interface DeletionRow {
  kind: HoldingTargetKind;
  pattern: string;
  how: DeletionMethod;
  text: string;
  /** Where the user can do it. Only a rule for the user has a link; empty for none. */
  link: string;
}

/** A declaration as the form holds it: lists as comma-separated text, numbers as typed. */
export interface DeclarationDraft {
  id: string;
  revision: string;
  optional: boolean;
  owner: DataOwner;
  category: string;
  jurisdiction: string;
  dependsOn: string;
  data: DataRow[];
  recipients: string;
  hosts: string;
  scripts: string;
  retention: string;
  cookies: string;
  storage: string;
  /** The paths on which the declaration is active. Empty: the whole site. */
  zones: string;
  deletion: DeletionRow[];
  text: string;
}

/** The attributes of a declaration that hold lists, by their name in the file. */
export const LIST_FIELDS = [
  "jurisdiction",
  "depends-on",
  "recipients",
  "hosts",
  "scripts",
  "cookies",
  "storage",
  "zones",
] as const;

/** The form of a declaration that does not exist yet: optional, about a person. */
export function emptyDraft(): DeclarationDraft {
  return {
    id: "",
    revision: "1",
    optional: true,
    owner: "person",
    category: "",
    jurisdiction: "",
    dependsOn: "",
    data: [],
    recipients: "",
    hosts: "",
    scripts: "",
    retention: "",
    cookies: "",
    storage: "",
    zones: "",
    deletion: [],
    text: "",
  };
}

/** The form of a declaration of a policy. */
export function draftOf(declaration: Declaration): DeclarationDraft {
  return {
    id: declaration.id,
    revision: String(declaration.revision),
    optional: declaration.optional,
    owner: declaration.owner,
    category: declaration.category,
    jurisdiction: declaration.jurisdiction.join(", "),
    dependsOn: declaration.dependsOn.join(", "),
    data: Object.entries(declaration.data).map(([item, operations]) => ({
      item,
      operations: [...operations],
    })),
    recipients: declaration.recipients.join(", "),
    hosts: declaration.hosts.join(", "),
    scripts: declaration.scripts.join(", "),
    retention: declaration.retention ?? "",
    cookies: declaration.cookies.join(", "),
    storage: declaration.storage.join(", "),
    zones: declaration.zones.join(", "),
    deletion: declaration.deletion.map((rule) => ({
      kind: rule.kind,
      pattern: rule.pattern,
      how: rule.how,
      text: rule.text,
      link: rule.how === "user" ? (rule.link ?? "") : "",
    })),
    text: declaration.text,
  };
}

/** The entries of a comma-separated list as the file writes it: trimmed, empty ones dropped. */
export function entries(text: string): string[] {
  return text
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

/** A form row that was added and never filled in. */
function isBlank(row: DeletionRow): boolean {
  return row.pattern.trim() === "" && row.text.trim() === "" && row.link.trim() === "";
}

/**
 * The deletion rule a row stands for, unchecked. A link on a rule for the privacy contact is
 * written too, so that the parser names it instead of the form dropping it.
 */
function ruleOf(row: DeletionRow): DeletionRule {
  const link = row.link.trim();
  return {
    kind: row.kind,
    pattern: row.pattern.trim(),
    how: row.how,
    text: row.text.trim(),
    ...(link === "" ? {} : { link }),
  } as DeletionRule;
}

/**
 * The declaration a draft stands for. Nothing is checked here: a value the format does not
 * allow is written as it is, and the parser names it with its line. A required declaration
 * without a category gets none written and so the format's default.
 */
export function declarationOf(draft: DeclarationDraft): Declaration {
  const data: Record<string, Operation[]> = {};
  for (const row of draft.data) {
    const item = row.item.trim();
    if (item === "" && row.operations.length === 0) continue;
    data[item] = [...new Set([...(data[item] ?? []), ...row.operations])];
  }
  const category = draft.category.trim();
  return {
    id: draft.id.trim(),
    revision: draft.revision.trim() === "" ? Number.NaN : Number(draft.revision),
    optional: draft.optional,
    owner: draft.owner,
    category: category === "" && !draft.optional ? "necessary" : category,
    jurisdiction: entries(draft.jurisdiction),
    dependsOn: entries(draft.dependsOn),
    data,
    recipients: entries(draft.recipients),
    hosts: entries(draft.hosts),
    scripts: entries(draft.scripts),
    ...(draft.retention.trim() === "" ? {} : { retention: draft.retention.trim() }),
    cookies: entries(draft.cookies),
    storage: entries(draft.storage),
    zones: entries(draft.zones),
    deletion: draft.deletion.filter((row) => !isBlank(row)).map(ruleOf),
    text: draft.text,
  };
}

/**
 * The policy with a declaration replaced, or added at the end when `original` is null. A
 * declaration keeps its place in the body when its ID changes.
 */
export function withDeclaration(
  policy: Policy,
  original: string | null,
  declaration: Declaration,
): Policy {
  if (original === null) {
    return {
      ...policy,
      body: [...policy.body, { declaration: declaration.id }],
      declarations: [...policy.declarations, declaration],
    };
  }
  return {
    ...policy,
    body: policy.body.map((part) =>
      "declaration" in part && part.declaration === original
        ? { declaration: declaration.id }
        : part,
    ),
    declarations: policy.declarations.map((entry) => (entry.id === original ? declaration : entry)),
  };
}

/** The policy without a declaration and without its place in the body. */
export function withoutDeclaration(policy: Policy, id: string): Policy {
  return {
    ...policy,
    body: policy.body.filter((part) => !("declaration" in part && part.declaration === id)),
    declarations: policy.declarations.filter((entry) => entry.id !== id),
  };
}

/** A `PRIVACY.md` and what the parser says about it. */
export interface Candidate {
  content: string;
  result: PrivacyMdResult;
}

/** Writes a policy as a `PRIVACY.md` and reads it again. */
export function candidateOf(policy: Policy): Candidate {
  const content = formatPrivacyMd(policy);
  return { content, result: parsePrivacyMd(content) };
}

/** The file a draft would give when it is applied to a policy, with the parser's verdict. */
export function candidateWith(
  policy: Policy,
  original: string | null,
  draft: DeclarationDraft,
): Candidate {
  return candidateOf(withDeclaration(policy, original, declarationOf(draft)));
}

/** The header of a policy as the form holds it. */
export interface HeaderDraft {
  locale: string;
  categories: { id: string; base: string; label: string }[];
}

/** The form of a policy's header. */
export function headerOf(policy: Pick<Policy, "locale" | "categories">): HeaderDraft {
  return {
    locale: policy.locale,
    categories: policy.categories.map((category) => ({
      id: category.id,
      base: category.base,
      label: category.label ?? "",
    })),
  };
}

/** The file a header draft would give when it is applied to a policy. */
export function candidateWithHeader(policy: Policy, header: HeaderDraft): Candidate {
  const categories = header.categories
    .filter((category) => category.id.trim() !== "" || category.label.trim() !== "")
    .map((category): AddedCategory => {
      const added = { id: category.id.trim(), base: category.base } as AddedCategory;
      if (category.label.trim() !== "") added.label = category.label.trim();
      return added;
    });
  return candidateOf({ ...policy, locale: header.locale.trim(), categories });
}

/**
 * The attribute an issue is about, read from the line it names: `cookies` for an issue on a
 * line `cookies: …`. Null when the line is no attribute line, e.g. in a text block.
 */
export function issueField(content: string, issue: Pick<PrivacyMdIssue, "line">): string | null {
  const line = content.split(/\r\n?|\n/)[issue.line - 1] ?? "";
  if (line.startsWith("<!--") || line.startsWith("-->")) return null;
  return /^([a-z][a-z-]*):/.exec(line)?.[1] ?? null;
}

/** A policy to start from: the header, a first paragraph, and one required declaration. */
export function skeleton(app: string, locale = "en"): string {
  return [
    POLICY_MARKER,
    `app: ${app}`,
    `locale: ${locale}`,
    COMMENT_END,
    "",
    "# Privacy policy",
    "",
    "{{controller.name}} runs this site. Questions go to {{controller.email}}.",
    "",
    DECLARATION_MARKER,
    "id: operation",
    "optional: false",
    "owner: person",
    COMMENT_END,
    "",
    "## Running the site",
    "",
    "We process what is needed to show you this site.",
    "",
    DECLARATION_END_MARKER,
    "",
  ].join("\n");
}

/** The attribute of a declaration a pattern is added to. */
export type PatternAttribute = "cookies" | "storage" | "scripts" | "hosts";

/** The result of a change to a policy's text. */
export type Changed =
  | { ok: true; content: string; policy: Policy }
  | { ok: false; issues: Pick<PrivacyMdIssue, "line" | "message">[] };

/**
 * Adds a pattern to an attribute of a declaration of a `PRIVACY.md`. A pattern the declaration
 * already has changes nothing. Answers the parser's issues when the content, or the result,
 * does not parse, and one issue when the policy has no such declaration.
 */
export function addPattern(
  content: string,
  declaration: string,
  attribute: PatternAttribute,
  pattern: string,
): Changed {
  const parsed = parsePrivacyMd(content);
  if (!parsed.ok) return parsed;
  const target = parsed.policy.declarations.find((entry) => entry.id === declaration);
  if (!target) {
    return {
      ok: false,
      issues: [{ line: 1, message: "The policy has no such declaration" }],
    };
  }
  const value = pattern.trim();
  if (target[attribute].includes(value)) {
    return { ok: true, content, policy: parsed.policy };
  }
  const next = candidateOf(
    withDeclaration(parsed.policy, declaration, {
      ...target,
      [attribute]: [...target[attribute], value],
    }),
  );
  return next.result.ok
    ? { ok: true, content: next.content, policy: next.result.policy }
    : next.result;
}

/**
 * Compares a policy with the one in force, as core does when the version is created
 * (protocol §5). Without a history of earlier versions: core's comparison decides.
 */
export async function compareWith(
  inForce: string | null,
  content: string,
): Promise<PolicyComparison | null> {
  const next = parsePrivacyMd(content);
  if (!next.ok) return null;
  const previous = inForce === null ? null : parsePrivacyMd(inForce);
  if (previous !== null && !previous.ok) return null;
  return comparePolicies(previous?.policy ?? null, next.policy);
}

/**
 * Sets the revisions a change needs (protocol §5, "Revision rules"): a declaration whose change
 * is breaking gets the revision after the one in force. A revision that was raised by hand stays:
 * it is allowed. Returns the content unchanged when the comparison has no such violation.
 */
export async function fixRevisions(inForce: string | null, content: string): Promise<string> {
  const comparison = await compareWith(inForce, content);
  const next = parsePrivacyMd(content);
  const previous = inForce === null ? null : parsePrivacyMd(inForce);
  if (!comparison || !next.ok || !previous?.ok) return content;
  const before = new Map(previous.policy.declarations.map((entry) => [entry.id, entry.revision]));
  const wanted = new Map<string, number>();
  for (const error of comparison.errors) {
    const revision = error.declaration === undefined ? undefined : before.get(error.declaration);
    if (error.declaration === undefined || revision === undefined) continue;
    if (error.code === "breaking_without_revision") wanted.set(error.declaration, revision + 1);
  }
  if (wanted.size === 0) return content;
  return formatPrivacyMd({
    ...next.policy,
    declarations: next.policy.declarations.map((entry) =>
      Object.assign({}, entry, { revision: wanted.get(entry.id) ?? entry.revision }),
    ),
  });
}
