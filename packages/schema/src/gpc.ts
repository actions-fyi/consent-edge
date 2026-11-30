/**
 * Global Privacy Control: which declarations the signal refuses (protocol §8, "Global Privacy
 * Control").
 */
import { baseCategory, type AddedCategory, type CategoryId } from "./category.ts";
import type { DeclarationId } from "./identifiers.ts";
import type { Jurisdiction } from "./jurisdiction.ts";

/** The request header that carries the signal. The value `1` means it is set. */
export const GPC_HEADER = "Sec-GPC";

/** True when the request carries the Global Privacy Control signal: `Sec-GPC: 1`. */
export function gpcSignal(headers: { get(name: string): string | null }): boolean {
  return headers.get(GPC_HEADER)?.trim() === "1";
}

/** Input of {@link gpcRefused}. */
export interface GpcInput {
  /** Whether the request carries the signal ({@link gpcSignal}). */
  signal: boolean;
  /** The visitor's jurisdiction; its `gpc` lists the base categories the signal refuses. */
  jurisdiction: Pick<Jurisdiction, "gpc">;
  /** The declarations of the policy version in force. */
  declarations: readonly { id: DeclarationId; optional: boolean; category: CategoryId }[];
  /** The categories the policy adds. */
  categories?: readonly AddedCategory[];
  /**
   * The party's grants. A declaration the party allowed while the signal was set (`gpc: true`)
   * is the party's own, later choice and is not refused.
   */
  grants?: Readonly<
    Record<DeclarationId, { state: string; gpc?: boolean | undefined } | undefined>
  >;
}

/**
 * The declarations Global Privacy Control refuses for a request, sorted (protocol §8).
 *
 * Without the signal: none. With it: every optional declaration whose category behaves like one
 * of the jurisdiction's `gpc` categories, except those the party allowed while the signal was
 * set. The signal never creates consent, and a declaration it refuses is not asked for.
 */
export function gpcRefused(input: GpcInput): DeclarationId[] {
  if (!input.signal || input.jurisdiction.gpc.length === 0) return [];
  const grants = input.grants ?? {};
  return input.declarations
    .filter((declaration) => {
      if (!declaration.optional) return false;
      const base = baseCategory(declaration.category, input.categories);
      if (base === undefined || !input.jurisdiction.gpc.includes(base)) return false;
      const grant = Object.hasOwn(grants, declaration.id) ? grants[declaration.id] : undefined;
      return !(grant?.state === "granted" && grant.gpc === true);
    })
    .map((declaration) => declaration.id)
    .toSorted();
}
