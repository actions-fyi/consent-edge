/**
 * The hashes of a policy: per text block, per declaration definition, and the root (protocol §3,
 * "Hashes").
 */
import * as v from "valibot";
import { hashBlock } from "./block.ts";
import {
  declarationDefinition,
  DeclarationDefinitionSchema,
  type Declaration,
  type DeclarationDefinition,
  type Policy,
} from "./declaration.ts";
import { hashCanonical, HashSchema, type Hash } from "./hash.ts";
import type { DeclarationId } from "./identifiers.ts";

/**
 * Hash of a declaration's definition: the hash of the canonical form (RFC 8785) of its canonical
 * definition (`declarationDefinition`). The text is not part of it; lists are sorted first, so
 * their order in the file does not matter.
 */
export async function hashDefinition(
  declaration: DeclarationDefinition | Declaration,
): Promise<Hash> {
  return hashCanonical(declarationDefinition(declaration));
}

/**
 * Valibot schema for a declaration snapshot: the canonical definition and the hash of the text
 * block. It is what a lock file and a policy version keep of a declaration.
 */
export const DeclarationSnapshotSchema = v.strictObject({
  ...DeclarationDefinitionSchema.entries,
  block: HashSchema,
});
/** A declaration's definition with the hash of its text block. */
export type DeclarationSnapshot = v.InferOutput<typeof DeclarationSnapshotSchema>;

/** The snapshot of a declaration: canonical definition and block hash. */
export async function snapshotDeclaration(declaration: Declaration): Promise<DeclarationSnapshot> {
  return { ...declarationDefinition(declaration), block: await hashBlock(declaration.text) };
}

/** The snapshots of a policy's declarations, sorted by ID. */
export async function snapshotDeclarations(
  policy: Pick<Policy, "declarations">,
): Promise<DeclarationSnapshot[]> {
  const snapshots = await Promise.all(policy.declarations.map(snapshotDeclaration));
  return snapshots.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The two hashes of one declaration. */
export interface DeclarationHashes {
  /** {@link hashDefinition}. */
  definition: Hash;
  /** `hashBlock` of the declaration's text. */
  block: Hash;
}

/** All hashes of a policy. */
export interface PolicyHashes {
  /** The root policy hash. */
  root: Hash;
  /** The hashes of each declaration. */
  declarations: Record<DeclarationId, DeclarationHashes>;
}

/**
 * Computes the hashes of a policy (protocol §3). The root is the hash of the canonical form of
 *
 * ```
 * { "v": 0, "app": …, "locale": …,
 *   "categories": { <id>: { "base": <base category>, "label": <label, if any> }, … },
 *   "body": [ { "text": <block hash> } | { "declaration": <id> }, … ],
 *   "declarations": { <id>: { "definition": <hash>, "block": <hash> }, … } }
 * ```
 *
 * with the body in document order. Texts are hashed as written: variables are not filled and
 * conditions are not decided. The root therefore changes with any change to a text, a definition,
 * an added category, the order of the parts, the app or the locale, and with nothing else.
 */
export async function policyHashes(policy: Policy): Promise<PolicyHashes> {
  const declarations: Record<DeclarationId, DeclarationHashes> = {};
  for (const declaration of policy.declarations) {
    declarations[declaration.id] = {
      definition: await hashDefinition(declaration),
      block: await hashBlock(declaration.text),
    };
  }
  const body = await Promise.all(
    policy.body.map(async (part) =>
      "text" in part ? { text: await hashBlock(part.text) } : { declaration: part.declaration },
    ),
  );
  const categories: Record<string, { base: string; label?: string }> = {};
  for (const { id, ...category } of policy.categories) categories[id] = category;
  const root = await hashCanonical({
    v: policy.v,
    app: policy.app,
    locale: policy.locale,
    categories,
    body,
    declarations,
  });
  return { root, declarations };
}

/** The two hashes of a declaration snapshot: of its definition, and its block hash. */
export async function snapshotHashes(snapshot: DeclarationSnapshot): Promise<DeclarationHashes> {
  const { block, ...definition } = snapshot;
  return { definition: await hashDefinition(definition), block };
}

/** The root policy hash ({@link policyHashes}). */
export async function hashPolicy(policy: Policy): Promise<Hash> {
  return (await policyHashes(policy)).root;
}
