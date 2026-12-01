/**
 * Declarations and the policy: the canonical parsed model of a `PRIVACY.md` (protocol §3).
 */
import * as v from "valibot";
import { AddedCategorySchema, CategoryIdSchema } from "./category.ts";
import {
  deletionRuleKey,
  DeletionRuleSchema,
  sortDeletionRules,
  type DeletionRule,
} from "./deletion.ts";
import { DurationSchema } from "./duration.ts";
import { DataOwnerSchema, OperationSchema } from "./enums.ts";
import { AppSlugSchema, DeclarationIdSchema, type DeclarationId } from "./identifiers.ts";
import { JurisdictionSelectorSchema } from "./jurisdiction.ts";
import { LocaleSchema } from "./locale.ts";
import { HostPatternSchema, NamePatternSchema, ScriptPatternSchema } from "./patterns.ts";
import { PROTOCOL_VERSION } from "./version.ts";
import { ZonePatternSchema } from "./zones.ts";

function distinct(values: readonly unknown[]): boolean {
  return new Set(values).size === values.length;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Longest text of one block, in characters. */
export const MAX_BLOCK_LENGTH = 200_000;

/** Valibot schema for a data item name: dot-separated lowercase segments, e.g. `contact.email`. */
export const DataItemSchema = v.pipe(
  v.string(),
  v.regex(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/, "Expected a data item such as contact.email"),
  v.maxLength(128),
);

/** Valibot schema for a recipient name: lowercase with `.`, `_`, `-`. */
export const NameSchema = v.pipe(
  v.string(),
  v.regex(/^[a-z0-9][a-z0-9._-]*$/, "Expected a lowercase name"),
  v.maxLength(128),
);

const revision = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

function set<S extends v.GenericSchema<string>>(schema: S, what: string) {
  return v.pipe(
    v.array(schema),
    v.check((values) => distinct(values), `${what} must be distinct`),
  );
}

const definitionEntries = {
  id: DeclarationIdSchema,
  revision,
  optional: v.boolean(),
  owner: DataOwnerSchema,
  category: CategoryIdSchema,
  jurisdiction: set(JurisdictionSelectorSchema, "Jurisdictions"),
  dependsOn: set(DeclarationIdSchema, "Dependencies"),
  data: v.record(
    DataItemSchema,
    v.pipe(
      v.array(OperationSchema),
      v.minLength(1),
      v.check((values) => distinct(values), "Operations must be distinct"),
    ),
  ),
  recipients: set(NameSchema, "Recipients"),
  hosts: set(HostPatternSchema, "Host patterns"),
  scripts: set(ScriptPatternSchema, "Script patterns"),
  retention: v.exactOptional(DurationSchema),
  cookies: set(NamePatternSchema, "Cookie patterns"),
  storage: set(NamePatternSchema, "Storage patterns"),
  /** The paths of the site on which the declaration is active; empty means the whole site. */
  zones: set(ZonePatternSchema, "Zones"),
  /** How deletion happens at the hosts and stores the SDK cannot delete at itself. */
  deletion: v.pipe(
    v.array(DeletionRuleSchema),
    v.check(
      (rules) => distinct(rules.map(deletionRuleKey)),
      "Deletion rules must be distinct by kind and pattern",
    ),
  ),
};

/**
 * Valibot schema for the definition of a declaration: everything but its text (protocol §3).
 * Unknown members are rejected.
 */
export const DeclarationDefinitionSchema = v.strictObject(definitionEntries);
/** The definition of a declaration: everything but its text. */
export type DeclarationDefinition = v.InferOutput<typeof DeclarationDefinitionSchema>;

/** Valibot schema for a declaration: its definition and its text block (protocol §3). */
export const DeclarationSchema = v.strictObject({
  ...definitionEntries,
  text: v.pipe(v.string(), v.maxLength(MAX_BLOCK_LENGTH)),
});
/** A declaration: the unit of consent (glossary: Declaration). */
export type Declaration = v.InferOutput<typeof DeclarationSchema>;

/** Valibot schema for one part of a policy's body: free text, or the place of a declaration. */
export const BodyPartSchema = v.union([
  v.strictObject({ text: v.pipe(v.string(), v.minLength(1), v.maxLength(MAX_BLOCK_LENGTH)) }),
  v.strictObject({ declaration: DeclarationIdSchema }),
]);
/** One part of a policy's body. */
export type BodyPart = v.InferOutput<typeof BodyPartSchema>;

/**
 * Valibot schema for a policy's shape (protocol §3). Unknown members are rejected. The rules that
 * span members are checked by {@link validatePolicy}.
 */
export const PolicySchema = v.strictObject({
  v: v.literal(PROTOCOL_VERSION),
  app: AppSlugSchema,
  locale: LocaleSchema,
  categories: v.pipe(
    v.array(AddedCategorySchema),
    v.check(
      (categories) => distinct(categories.map((category) => category.id)),
      "Categories must be distinct",
    ),
  ),
  body: v.array(BodyPartSchema),
  declarations: v.array(DeclarationSchema),
});
/** A policy: the parsed content of a `PRIVACY.md` (glossary: Policy). */
export type Policy = v.InferOutput<typeof PolicySchema>;

/**
 * The union of the declaration IDs of a build's `as const` data, for type-checking the IDs code
 * names (protocol §13). It accepts a policy or a lock (`{ declarations: [{ id: "a" }, …] }`), a
 * list of declarations, or a list of IDs:
 *
 * ```ts
 * const build = { declarations: [{ id: "a" }, { id: "b" }] } as const;
 * type Id = DeclarationIdOf<typeof build>; // "a" | "b"
 * ```
 */
export type DeclarationIdOf<P> = P extends { readonly declarations: infer D }
  ? DeclarationIdOf<D>
  : P extends readonly (infer E)[]
    ? E extends { readonly id: infer I extends string }
      ? I
      : E extends string
        ? E
        : never
    : never;

/** A deletion rule with its members in one order and nothing else. */
function canonicalRule(rule: DeletionRule): DeletionRule {
  const { kind, pattern, text } = rule;
  if (rule.how === "manual") return { kind, pattern, how: rule.how, text };
  return rule.link === undefined
    ? { kind, pattern, how: rule.how, text }
    : { kind, pattern, how: rule.how, text, link: rule.link };
}

function sorted(values: readonly string[]): string[] {
  return values.toSorted(compare);
}

/**
 * The definition of a declaration in canonical order (protocol §3): `jurisdiction`, `dependsOn`,
 * `recipients`, `hosts`, `scripts`, `cookies`, `storage`, `zones` and each list of operations
 * sorted ascending by code unit; `deletion` sorted by kind, then pattern; `text` left out. Two declarations that mean the same have the same
 * canonical definition.
 */
export function declarationDefinition(
  declaration: DeclarationDefinition | Declaration,
): DeclarationDefinition {
  const data: DeclarationDefinition["data"] = {};
  for (const item of Object.keys(declaration.data).toSorted(compare)) {
    data[item] = (declaration.data[item] ?? []).toSorted(compare);
  }
  return {
    id: declaration.id,
    revision: declaration.revision,
    optional: declaration.optional,
    owner: declaration.owner,
    category: declaration.category,
    jurisdiction: sorted(declaration.jurisdiction),
    dependsOn: sorted(declaration.dependsOn),
    data,
    recipients: sorted(declaration.recipients),
    hosts: sorted(declaration.hosts),
    scripts: sorted(declaration.scripts),
    ...(declaration.retention === undefined ? {} : { retention: declaration.retention }),
    cookies: sorted(declaration.cookies),
    storage: sorted(declaration.storage),
    zones: sorted(declaration.zones),
    deletion: sortDeletionRules(declaration.deletion).map(canonicalRule),
  };
}

/**
 * The declarations a declaration depends on, directly or through others, without itself.
 * Unknown IDs are kept; cycles end.
 */
export function transitiveDependencies(
  declarations: readonly Pick<DeclarationDefinition, "id" | "dependsOn">[],
  id: DeclarationId,
): DeclarationId[] {
  const byId = new Map(declarations.map((declaration) => [declaration.id, declaration]));
  const seen = new Set<DeclarationId>();
  const queue = [...(byId.get(id)?.dependsOn ?? [])];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (next === id || seen.has(next)) continue;
    seen.add(next);
    queue.push(...(byId.get(next)?.dependsOn ?? []));
  }
  return [...seen].toSorted(compare);
}
