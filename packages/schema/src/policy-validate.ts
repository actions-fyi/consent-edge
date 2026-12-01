/**
 * The rules of a policy that span its members (protocol §3, "Rules").
 */
import * as v from "valibot";
import { baseCategory, isBaseCategory } from "./category.ts";
import { PolicySchema, type Policy } from "./declaration.ts";
import { jurisdictionWithin } from "./jurisdiction.ts";
import { RESERVED_DECLARATION_ID, type DeclarationId } from "./identifiers.ts";
import { withoutReceived } from "./problem.ts";
import { matchesHostPattern } from "./patterns.ts";
import { parseTemplate } from "./template.ts";
import { zonesWithin } from "./zones.ts";

/** Codes of the issues {@link validatePolicy} reports. */
export const POLICY_ISSUE_CODES = [
  /** The shape of protocol §3 is violated. */
  "schema",
  /** A declaration ID appears twice. */
  "duplicate_declaration",
  /** A declaration uses the ID consentedge keeps for its own section. */
  "reserved_declaration",
  /** `dependsOn` names a declaration the policy does not have. */
  "unknown_dependency",
  /** A declaration depends on itself. */
  "self_dependency",
  /** A declaration depends on itself through others. */
  "dependency_cycle",
  /** A required declaration depends on an optional one. */
  "required_depends_on_optional",
  /** An optional declaration depends on an optional one of another owner. */
  "dependency_owner_mismatch",
  /** A declaration about public data is optional: nobody could consent to it. */
  "public_optional",
  /** An optional declaration has no text to consent to. */
  "optional_without_text",
  /** The body places a declaration the policy does not have. */
  "body_unknown_declaration",
  /** The body places a declaration twice. */
  "body_duplicate_declaration",
  /** A declaration has no place in the body. */
  "declaration_not_in_body",
  /** A text contains a malformed tag of the template language. */
  "invalid_template",
  /** A declaration names a category that is neither a base category nor added by the policy. */
  "unknown_category",
  /** The policy adds a category under the ID of a base category. */
  "reserved_category",
  /** An optional declaration is in a category that behaves like `necessary`. */
  "optional_necessary",
  /** A declaration depends on one that applies in fewer jurisdictions than it does. */
  "dependency_jurisdiction",
  /** A declaration is active on paths where one it depends on is not. */
  "dependency_zone",
  /** A deletion rule for a host names a host the declaration does not list in `hosts`. */
  "deletion_host_not_declared",
] as const;
/** One of {@link POLICY_ISSUE_CODES}. */
export type PolicyIssueCode = (typeof POLICY_ISSUE_CODES)[number];

/** The name a `*.` host pattern stands for, with its leading dot; `undefined` for an exact one. */
function wildcardSuffix(pattern: string): string | undefined {
  return pattern.startsWith("*.") ? pattern.slice(1) : undefined;
}

/**
 * True when a declared host pattern covers the pattern of a deletion rule: an exact rule host
 * that it matches, or a wildcard rule that is the same wildcard or one below it.
 */
function hostCovers(declared: string, rule: string): boolean {
  const ruleSuffix = wildcardSuffix(rule);
  if (ruleSuffix === undefined) return matchesHostPattern(declared, rule);
  const declaredSuffix = wildcardSuffix(declared);
  return declaredSuffix !== undefined && ruleSuffix.endsWith(declaredSuffix);
}

/** A violated rule. */
export interface PolicyIssue {
  code: PolicyIssueCode;
  message: string;
  /** Dotted path of the offending member, for `schema`. */
  path?: string;
  /** The declaration concerned. */
  declaration?: DeclarationId;
  /** Index of the body part concerned, for a variable in free text. */
  part?: number;
  /** Offset of the malformed tag in the text, in UTF-16 code units. */
  offset?: number;
}

/** The result of {@link validatePolicy}. */
export type PolicyValidation = { ok: true; policy: Policy } | { ok: false; issues: PolicyIssue[] };

/** Options of {@link validatePolicy}. */
export interface ValidatePolicyOptions {
  /** Accept the reserved declaration: for a policy consentedge's own section was added to. */
  allowReserved?: boolean;
}

/**
 * Checks a policy against the shape and the rules of protocol §3. Returns the parsed policy, or
 * every issue found. Messages name where a value is wrong, never the value.
 */
export function validatePolicy(
  input: unknown,
  options: ValidatePolicyOptions = {},
): PolicyValidation {
  const parsed = v.safeParse(PolicySchema, input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.issues.map((issue) => ({
        code: "schema",
        path: v.getDotPath(issue) ?? "",
        message: withoutReceived(issue.message),
      })),
    };
  }
  const policy = parsed.output;
  const issues: PolicyIssue[] = [];
  for (const category of policy.categories) {
    if (isBaseCategory(category.id)) {
      issues.push({
        code: "reserved_category",
        message: `${category.id} is a base category and cannot be added`,
      });
    }
  }
  const byId = new Map<DeclarationId, Policy["declarations"][number]>();
  const duplicated = new Set<DeclarationId>();

  for (const declaration of policy.declarations) {
    const { id } = declaration;
    if (byId.has(id)) {
      duplicated.add(id);
      issues.push({
        code: "duplicate_declaration",
        declaration: id,
        message: `Declaration ${id} appears twice`,
      });
      continue;
    }
    byId.set(id, declaration);
    if (id === RESERVED_DECLARATION_ID && options.allowReserved !== true) {
      issues.push({
        code: "reserved_declaration",
        declaration: id,
        message: `The ID ${id} is reserved`,
      });
    }
  }

  for (const declaration of byId.values()) {
    const { id } = declaration;
    if (declaration.optional && declaration.owner === "public") {
      issues.push({
        code: "public_optional",
        declaration: id,
        message: `${id} is about public data and cannot be optional`,
      });
    }
    const base = baseCategory(declaration.category, policy.categories);
    if (base === undefined) {
      issues.push({
        code: "unknown_category",
        declaration: id,
        message: `${id} names the category ${declaration.category}, which the policy does not have`,
      });
    } else if (base === "necessary" && declaration.optional) {
      issues.push({
        code: "optional_necessary",
        declaration: id,
        message: `${id} is optional and cannot be in a category that behaves like necessary`,
      });
    }
    if (declaration.optional && declaration.text.trim() === "") {
      issues.push({
        code: "optional_without_text",
        declaration: id,
        message: `${id} is optional and needs a text block`,
      });
    }
    for (const dependency of declaration.dependsOn) {
      const target = byId.get(dependency);
      if (dependency === id) {
        issues.push({
          code: "self_dependency",
          declaration: id,
          message: `${id} depends on itself`,
        });
      } else if (!target) {
        issues.push({
          code: "unknown_dependency",
          declaration: id,
          message: `${id} depends on ${dependency}, which is not declared`,
        });
      } else if (!declaration.optional && target.optional) {
        issues.push({
          code: "required_depends_on_optional",
          declaration: id,
          message: `${id} is required and cannot depend on the optional ${dependency}`,
        });
      } else if (declaration.optional && target.optional && declaration.owner !== target.owner) {
        issues.push({
          code: "dependency_owner_mismatch",
          declaration: id,
          message: `${id} and ${dependency} are optional and must have the same owner`,
        });
      } else if (!jurisdictionWithin(declaration.jurisdiction, target.jurisdiction)) {
        issues.push({
          code: "dependency_jurisdiction",
          declaration: id,
          message: `${id} applies in places where ${dependency}, which it depends on, does not`,
        });
      } else if (!zonesWithin(declaration.zones, target.zones)) {
        issues.push({
          code: "dependency_zone",
          declaration: id,
          message: `${id} is active on paths where ${dependency}, which it depends on, is not`,
        });
      }
    }
    for (const rule of declaration.deletion) {
      if (rule.kind !== "host") continue;
      if (declaration.hosts.some((host) => hostCovers(host, rule.pattern))) continue;
      issues.push({
        code: "deletion_host_not_declared",
        declaration: id,
        message: `${id} has a deletion rule for a host that its hosts do not list`,
      });
    }
    for (const found of parseTemplate(declaration.text).issues) {
      issues.push({
        code: "invalid_template",
        declaration: id,
        offset: found.offset,
        message: `Malformed tag in the text of ${id}: ${found.code}`,
      });
    }
  }

  for (const id of byId.keys()) {
    const seen = new Set<DeclarationId>();
    const queue = (byId.get(id)?.dependsOn ?? []).filter((dependency) => dependency !== id);
    let cyclic = false;
    for (let next = queue.shift(); next !== undefined && !cyclic; next = queue.shift()) {
      if (seen.has(next)) continue;
      seen.add(next);
      for (const further of byId.get(next)?.dependsOn ?? []) {
        if (further === id) cyclic = true;
        else if (further !== next) queue.push(further);
      }
    }
    if (cyclic) {
      issues.push({
        code: "dependency_cycle",
        declaration: id,
        message: `${id} depends on itself through other declarations`,
      });
    }
  }

  const placed = new Set<DeclarationId>();
  policy.body.forEach((part, index) => {
    if ("text" in part) {
      for (const found of parseTemplate(part.text).issues) {
        issues.push({
          code: "invalid_template",
          part: index,
          offset: found.offset,
          message: `Malformed tag in the text: ${found.code}`,
        });
      }
    } else if (!byId.has(part.declaration)) {
      issues.push({
        code: "body_unknown_declaration",
        part: index,
        declaration: part.declaration,
        message: `The body places ${part.declaration}, which is not declared`,
      });
    } else if (placed.has(part.declaration)) {
      // A declaration that appears twice is reported once, as a duplicate declaration.
      if (duplicated.has(part.declaration)) return;
      issues.push({
        code: "body_duplicate_declaration",
        part: index,
        declaration: part.declaration,
        message: `The body places ${part.declaration} twice`,
      });
    } else {
      placed.add(part.declaration);
    }
  });
  for (const id of byId.keys()) {
    if (!placed.has(id)) {
      issues.push({
        code: "declaration_not_in_body",
        declaration: id,
        message: `${id} has no place in the body`,
      });
    }
  }

  return issues.length === 0 ? { ok: true, policy } : { ok: false, issues };
}
