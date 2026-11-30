/** The data of `src/regions.generated.ts`, read from the pinned `@c15t/schema`. */
export function loadRegions(): Promise<{
  source: Record<string, string>;
  eu: string[];
  eea: string[];
  uk: string[];
  rules: unknown[];
}>;
/** The text of `src/regions.generated.ts` as it is on disk. */
export function readGeneratedRegions(): Promise<string>;
/** The text of `src/regions.generated.ts` before formatting. */
export function renderRegions(): Promise<string>;
