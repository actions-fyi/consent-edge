/**
 * Which documents a declaration's section belongs to, and which sections make up one policy
 * version (protocol §5; glossary: Document, Policy version).
 *
 * The manifest does not say which document a section is part of. Core decides by rule:
 *
 * - The section of a purpose whose instrument is about a document goes into that document:
 *   `contract` into `terms`, `processor_agreement` into `processing_agreement`,
 *   `confidentiality_terms` into `data_use`.
 * - The section of every purpose of class `personal` goes into `privacy_notice`, whatever its
 *   instrument, and so does the section of a purpose that belongs to no other document.
 * - Deployer and catalogue sections go where their placement says, before or after the app's.
 */
import type { Hash, Instrument, Manifest, Purpose, SectionRef } from "@consentedge/schema";
import type { PlacementRecord } from "../store/index.ts";

/**
 * The document whose acceptance an instrument's condition is about (protocol §8: "terms accepted
 * at their current revision", "the organisation accepted the document at its current revision").
 * The protocol does not name the documents; these are the glossary's.
 */
export const INSTRUMENT_DOCUMENTS: Readonly<Partial<Record<Instrument, string>>> = {
  contract: "terms",
  processor_agreement: "processing_agreement",
  confidentiality_terms: "data_use",
};

/** The document every deployment has (legal rule N1). */
export const PRIVACY_NOTICE = "privacy_notice";

/** The documents a purpose's section is part of. */
export function documentsOfPurpose(purpose: Pick<Purpose, "instrument" | "class">): string[] {
  const own = INSTRUMENT_DOCUMENTS[purpose.instrument];
  if (own === undefined) return [PRIVACY_NOTICE];
  return purpose.class === "personal" ? [own, PRIVACY_NOTICE] : [own];
}

/** True when a section or placement applies to a locale and region; absent limits match all. */
export function matchesVariant(
  limits: { locale?: string | null | undefined; regions?: readonly string[] | null | undefined },
  locale: string,
  region: string,
): boolean {
  const localeFits =
    limits.locale === undefined || limits.locale === null || limits.locale === locale;
  const regionFits =
    limits.regions === undefined || limits.regions === null || limits.regions.includes(region);
  return localeFits && regionFits;
}

/** One section of an outline: the hash of its text as written, and whose text it is. */
export interface OutlineSection {
  /** Hash of the text before template variables are resolved. */
  hash: Hash;
  owner: "app" | "deployer" | "catalogue";
  /** The purposes whose declaration the section belongs to; empty for placed sections. */
  purposes: string[];
}

/** The sections of one document for one locale and region, in order. */
export interface DocumentOutline {
  document: string;
  locale: string;
  region: string;
  sections: OutlineSection[];
}

function placed(
  placements: readonly PlacementRecord[],
  app: string,
  document: string,
  position: PlacementRecord["position"],
  locale: string,
  region: string,
): OutlineSection[] {
  return placements
    .filter(
      (placement) =>
        placement.document === document &&
        placement.position === position &&
        (placement.app === null || placement.app === app) &&
        matchesVariant(placement, locale, region),
    )
    .toSorted((a, b) => a.sort - b.sort || a.id.localeCompare(b.id))
    .map((placement) => ({ hash: placement.hash, owner: placement.owner, purposes: [] }));
}

function declared(
  manifest: Manifest,
  document: string,
  locale: string,
  region: string,
): OutlineSection[] {
  const sections = new Map<Hash, OutlineSection>();
  for (const purpose of manifest.purposes) {
    const section: SectionRef | undefined = purpose.section;
    if (section === undefined || !documentsOfPurpose(purpose).includes(document)) continue;
    if (!matchesVariant(section, locale, region)) continue;
    // Two purposes may share one text; it appears once, where it was first named.
    const known = sections.get(section.hash);
    if (known) known.purposes.push(purpose.id);
    else sections.set(section.hash, { hash: section.hash, owner: "app", purposes: [purpose.id] });
  }
  return [...sections.values()];
}

/**
 * Outlines every document of an app for every locale and region of the deployment: placed
 * sections that go before, the app's sections in manifest order, placed sections that go after. A
 * hash appears once per document. Combinations without any section yield no outline.
 */
export function outlineDocuments(
  manifest: Manifest,
  placements: readonly PlacementRecord[],
  locales: readonly string[],
  regions: readonly string[],
): DocumentOutline[] {
  const documents = new Set<string>(placements.map((placement) => placement.document));
  for (const purpose of manifest.purposes) {
    if (purpose.section === undefined) continue;
    for (const document of documentsOfPurpose(purpose)) documents.add(document);
  }
  const outlines: DocumentOutline[] = [];
  for (const document of [...documents].toSorted()) {
    for (const locale of locales) {
      for (const region of regions) {
        const seen = new Set<Hash>();
        const sections = [
          ...placed(placements, manifest.app, document, "before", locale, region),
          ...declared(manifest, document, locale, region),
          ...placed(placements, manifest.app, document, "after", locale, region),
        ].filter((section) => !seen.has(section.hash) && seen.add(section.hash));
        if (sections.length > 0) outlines.push({ document, locale, region, sections });
      }
    }
  }
  return outlines;
}
