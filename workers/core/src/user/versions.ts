/**
 * Which published policy version a user is shown (glossary: "The policy is per deployment, locale
 * and region. It never varies per user").
 */
import type { Hash } from "@consentedge/schema";
import type { Settings } from "../policy/settings.ts";
import type { PolicyVersionRow, Store } from "../store/index.ts";
import type { SectionView, Variant } from "./types.ts";

export type { SectionView, Variant } from "./types.ts";

/**
 * The version in force of each document, for the variant that fits the request best. Per document
 * the candidates are the newest published version of every locale and region. Preference: the
 * requested locale and region; the requested locale in the default region, then in any; the
 * deployment's first locale likewise; otherwise the newest of all.
 */
export function currentVersions(
  published: readonly PolicyVersionRow[],
  variant: Variant,
  settings: Pick<Settings, "locales" | "regions">,
): Map<string, PolicyVersionRow> {
  // `published` is sorted by effective date, so a later row replaces an earlier one.
  const newest = new Map<string, Map<string, PolicyVersionRow>>();
  for (const row of published) {
    if (row.state !== "published") continue;
    const variants = newest.get(row.version.document) ?? new Map<string, PolicyVersionRow>();
    variants.set(`${row.version.locale}\n${row.version.region}`, row);
    newest.set(row.version.document, variants);
  }
  const locales = [variant.locale, settings.locales[0]].filter((l) => l !== undefined);
  const regions = [variant.region, settings.regions[0]].filter((r) => r !== undefined);
  const result = new Map<string, PolicyVersionRow>();
  for (const [document, variants] of newest) {
    const rows = [...variants.values()];
    let chosen: PolicyVersionRow | undefined;
    for (const locale of locales) {
      const inLocale = rows.filter((row) => row.version.locale === locale);
      chosen =
        regions
          .map((region) => inLocale.find((row) => row.version.region === region))
          .find(Boolean) ?? inLocale.at(-1);
      if (chosen) break;
    }
    chosen ??= rows
      .toSorted(
        (a, b) =>
          a.version.effectiveAt.localeCompare(b.version.effectiveAt) || a.id.localeCompare(b.id),
      )
      .at(-1);
    if (chosen) result.set(document, chosen);
  }
  return result;
}

/** The texts of a version's sections, in document order. */
export async function versionSections(store: Store, row: PolicyVersionRow): Promise<SectionView[]> {
  const byHash = new Map(
    (await store.getSections(row.version.sections)).map((section) => [section.hash, section.text]),
  );
  return row.version.sections.flatMap((hash) => {
    const text = byHash.get(hash);
    return text === undefined ? [] : [{ hash, text }];
  });
}

/**
 * The published text of declared sections: for each hash a manifest names, the text as it stands
 * in the given versions, with template variables resolved. A section that is in none of the
 * versions has no entry: only published text is shown.
 */
export async function publishedSectionTexts(
  store: Store,
  versions: Iterable<PolicyVersionRow>,
): Promise<Map<Hash, SectionView>> {
  const hashes = new Set<Hash>();
  for (const row of versions) for (const hash of row.version.sections) hashes.add(hash);
  const texts = new Map<Hash, SectionView>();
  for (const section of await store.getSections([...hashes])) {
    texts.set(section.source ?? section.hash, { hash: section.hash, text: section.text });
  }
  return texts;
}
