/**
 * How the data of a declaration is deleted where the SDK cannot delete it itself (protocol §3,
 * "Deletion"): a step for the privacy contact, or guidance for the user.
 */
import * as v from "valibot";
import type { DeclarationId } from "./identifiers.ts";
import {
  hostPatternProblem,
  hostPatternSpecificity,
  matchesHostPattern,
  matchesNamePattern,
  namePatternProblem,
  namePatternSpecificity,
  normalizeHost,
} from "./patterns.ts";

/**
 * What a holding can be at (protocol §3): an outbound `host` the data was sent to, or a `store`
 * the app wrote it to (a table, a KV namespace, a bucket, a queue).
 */
export const HOLDING_TARGET_KINDS = ["host", "store"] as const;
/** One of {@link HOLDING_TARGET_KINDS}. */
export type HoldingTargetKind = (typeof HOLDING_TARGET_KINDS)[number];

/**
 * How deletion happens where a deletion rule says so (protocol §3):
 *
 * - `manual`: a step for the privacy contact. The rule's text is the instructions.
 * - `user`: the user does it. The rule's text is the guidance, with an optional link.
 */
export const DELETION_METHODS = ["manual", "user"] as const;
/** One of {@link DELETION_METHODS}. */
export type DeletionMethod = (typeof DELETION_METHODS)[number];

/** Longest text of a deletion rule, in characters. */
export const MAX_DELETION_TEXT_LENGTH = 2000;
/** Longest link of a deletion rule, in characters. */
export const MAX_DELETION_LINK_LENGTH = 2048;

/** True for one line of text: no double quote and no control character. */
function isRuleText(value: string): boolean {
  return [...value].every((char) => char !== '"' && char >= " " && char !== "\u007F");
}

/**
 * Says why a string is not the text of a deletion rule, or `null` if it is one (protocol §3):
 * one line of 1 to 2000 characters, without `"`, without control characters and without `{{`.
 * The text is not a template: no variable is filled in it.
 */
export function deletionTextProblem(value: string): string | null {
  if (value.trim() === "") return "The text of a deletion rule is not empty";
  if (value.length > MAX_DELETION_TEXT_LENGTH) {
    return `The text of a deletion rule has at most ${MAX_DELETION_TEXT_LENGTH} characters`;
  }
  if (!isRuleText(value)) return "The text of a deletion rule is one line without a quote";
  if (value.includes("{{")) return "The text of a deletion rule is not a template";
  if (value.includes("-->") || value.includes("<!--")) {
    return "The text of a deletion rule contains no comment marker";
  }
  return null;
}

/**
 * Says why a string is not the link of a deletion rule, or `null` if it is one (protocol §3): an
 * `https:` URL of at most 2048 characters without spaces and without credentials.
 */
export function deletionLinkProblem(value: string): string | null {
  if (value.length > MAX_DELETION_LINK_LENGTH || /\s/.test(value)) {
    return "The link of a deletion rule is a URL without spaces";
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "The link of a deletion rule is an https URL";
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    return "The link of a deletion rule is an https URL";
  }
  return null;
}

/**
 * Says why a string is not the pattern of a deletion rule of this kind, or `null` if it is one:
 * a host pattern for `host`, a name pattern for the name of a `store`.
 */
export function deletionPatternProblem(kind: HoldingTargetKind, value: string): string | null {
  return kind === "host" ? hostPatternProblem(value) : namePatternProblem(value);
}

const target = {
  /** Whether the rule is about an outbound host or a store. */
  kind: v.picklist(HOLDING_TARGET_KINDS),
  /** A host pattern, or a name pattern for the store's name. */
  pattern: v.string(),
};
const text = v.pipe(
  v.string(),
  v.check((value: string) => deletionTextProblem(value) === null, "Expected one line of text"),
);

/**
 * Valibot schema for a deletion rule of a declaration (protocol §3): for the hosts or stores its
 * pattern matches, how the data is deleted. Unknown members are rejected.
 */
export const DeletionRuleSchema = v.pipe(
  v.variant("how", [
    v.strictObject({ ...target, how: v.literal("manual"), text }),
    v.strictObject({
      ...target,
      how: v.literal("user"),
      text,
      link: v.exactOptional(
        v.pipe(
          v.string(),
          v.check((value: string) => deletionLinkProblem(value) === null, "Expected an https URL"),
        ),
      ),
    }),
  ]),
  v.check(
    (rule) => deletionPatternProblem(rule.kind, rule.pattern) === null,
    "Expected a host pattern for a host and a name pattern for a store",
  ),
);
/** A deletion rule of a declaration. */
export type DeletionRule = v.InferOutput<typeof DeletionRuleSchema>;

/** The key of a deletion rule in its declaration: its kind and its pattern. One rule per key. */
export function deletionRuleKey(rule: Pick<DeletionRule, "kind" | "pattern">): string {
  return `${rule.kind} ${rule.pattern}`;
}

/** The deletion rules in canonical order (protocol §3): by kind, then by pattern. */
export function sortDeletionRules(rules: readonly DeletionRule[]): DeletionRule[] {
  return rules.toSorted(
    (a, b) =>
      Number(deletionRuleKey(a) > deletionRuleKey(b)) -
      Number(deletionRuleKey(a) < deletionRuleKey(b)),
  );
}

/** The parts of a `deletion` line: kind, pattern, method, quoted text, optional link. */
const DELETION_LINE = new RegExp(
  `^(${HOLDING_TARGET_KINDS.join("|")})\\s+(\\S+)\\s*=\\s*(${DELETION_METHODS.join("|")})\\s+"([^"]*)"(?:\\s+(\\S+))?$`,
);

/**
 * Reads the value of a `deletion` line of a `PRIVACY.md` (protocol §3):
 *
 * ```
 * host *.analytics.example = manual "Ask Example Analytics to delete the visitor ID."
 * store legacy-crm = user "Sign in to the CRM and remove your profile." https://crm.example/me
 * ```
 *
 * Returns the rule, or a string that says what is wrong.
 */
export function parseDeletionRule(value: string): DeletionRule | string {
  const match = DELETION_LINE.exec(value.trim());
  if (!match) return 'expected <host | store> <pattern> = <manual | user> "<text>" <link>';
  const [, kind, pattern, how, ruleText, link] = match;
  const problem =
    deletionPatternProblem(kind as HoldingTargetKind, pattern ?? "") ??
    deletionTextProblem(ruleText ?? "");
  if (problem !== null) return problem;
  if (link !== undefined && how === "manual") return "Only a rule for the user has a link";
  const linkProblem = link === undefined ? null : deletionLinkProblem(link);
  if (linkProblem !== null) return linkProblem;
  const rule = { kind, pattern, how, text: ruleText, ...(link === undefined ? {} : { link }) };
  const parsed = v.safeParse(DeletionRuleSchema, rule);
  return parsed.success ? parsed.output : "expected a deletion rule";
}

/** Writes a deletion rule as the value of a `deletion` line ({@link parseDeletionRule}). */
export function formatDeletionRule(rule: DeletionRule): string {
  const link = rule.how === "user" && rule.link !== undefined ? ` ${rule.link}` : "";
  return `${rule.kind} ${rule.pattern} = ${rule.how} "${rule.text}"${link}`;
}

/** A place data is held at: a host it was sent to, or a store it was written to. */
export interface DeletionTarget {
  kind: HoldingTargetKind;
  /** The host name, or the name of the store. */
  name: string;
}

/** How the data at one target is deleted. */
export type DeletionDecision =
  /** A store the SDK controls: it deletes the data itself. */
  | { how: "automatic" }
  /** A step for the privacy contact. `rule` is absent for a host no rule names. */
  | { how: "manual"; rule?: Extract<DeletionRule, { how: "manual" }> }
  /** The user does it, with the rule's guidance. */
  | { how: "user"; rule: Extract<DeletionRule, { how: "user" }> };

/**
 * Decides how the data a declaration holds at a target is deleted (protocol §3, "Deletion").
 *
 * 1. Of the declaration's rules of the target's kind whose pattern matches the target's name,
 *    the most specific decides; ties go to the lower pattern.
 * 2. A store no rule matches is `automatic`: the SDK controls it and deletes there itself.
 * 3. A host no rule matches is `manual`, without instructions. The SDK cannot delete at another
 *    party, so the privacy contact gets a task rather than nothing.
 */
export function deletionFor(
  declaration: { deletion?: readonly DeletionRule[] | undefined },
  where: DeletionTarget,
): DeletionDecision {
  const host = where.kind === "host" ? normalizeHost(where.name) : undefined;
  const matching = (declaration.deletion ?? [])
    .filter((rule) => rule.kind === where.kind)
    .filter((rule) =>
      where.kind === "host"
        ? host !== undefined && matchesHostPattern(rule.pattern, host)
        : matchesNamePattern(rule.pattern, where.name),
    )
    .map((rule) => ({
      rule,
      specificity:
        where.kind === "host"
          ? hostPatternSpecificity(rule.pattern)
          : namePatternSpecificity(rule.pattern),
    }))
    .toSorted(
      (a, b) =>
        b.specificity - a.specificity ||
        Number(a.rule.pattern > b.rule.pattern) - Number(a.rule.pattern < b.rule.pattern),
    );
  const rule = matching[0]?.rule;
  if (rule === undefined) return where.kind === "store" ? { how: "automatic" } : { how: "manual" };
  return rule.how === "manual" ? { how: "manual", rule } : { how: "user", rule };
}

/** Guidance for the user: one rule of the method `user`, with its declaration. */
export interface DeletionGuidance {
  declaration: DeclarationId;
  kind: HoldingTargetKind;
  pattern: string;
  /** What the user is told to do. Plain text; whoever makes HTML of it treats it as untrusted. */
  text: string;
  /** Where the user can do it. */
  link?: string;
}

/**
 * The guidance a user is shown after a withdrawal or an erasure request (protocol §12, "Deletion
 * guidance"): every deletion rule of the method `user` of the declarations concerned, sorted by
 * declaration, kind and pattern. `scope` lists the declarations withdrawn; `"all"` stands for
 * every declaration, as an erasure of everything concerns them all. It is taken from the policy
 * alone, so the privacy portal and the middleware's policy page can show it without asking the
 * app.
 */
export function deletionGuidance(
  declarations: readonly { id: DeclarationId; deletion?: readonly DeletionRule[] | undefined }[],
  scope: Iterable<DeclarationId> | "all",
): DeletionGuidance[] {
  const wanted = scope === "all" ? undefined : new Set(scope);
  return declarations
    .filter((declaration) => wanted === undefined || wanted.has(declaration.id))
    .toSorted((a, b) => Number(a.id > b.id) - Number(a.id < b.id))
    .flatMap((declaration) =>
      sortDeletionRules(declaration.deletion ?? []).flatMap((rule) =>
        rule.how === "user"
          ? [
              {
                declaration: declaration.id,
                kind: rule.kind,
                pattern: rule.pattern,
                text: rule.text,
                ...(rule.link === undefined ? {} : { link: rule.link }),
              },
            ]
          : [],
      ),
    );
}
