/**
 * Creating policy versions from stored section blocks (protocol §5). Published text is
 * immutable, hashed and approved. Nothing writes legal text at request time.
 *
 * A version is assembled when it is created: the sections of the app, the deployer and the
 * catalogue are put in order, their template variables are resolved from the deployment settings,
 * and the resulting texts are stored by hash. From then on the version is a fixed list of hashes.
 */
import {
  compareTiers,
  hashSection,
  maxTier,
  normalizeSectionText,
  policyVersionId,
  PolicyVersionSchema,
} from "@consentedge/schema";
import type { Hash, Manifest, Tier, Timestamp } from "@consentedge/schema";
import * as v from "valibot";
import { HttpProblem } from "../http/problem.ts";
import type { PolicyVersionRow, SectionInput, Store } from "../store/index.ts";
import { documentsOfPurpose, outlineDocuments, type DocumentOutline } from "./documents.ts";
import { SUPERSEDED } from "./lifecycle.ts";
import type { Settings } from "./settings.ts";
import { resolveTemplate } from "./template.ts";

/** What {@link assembleVersions} works from. */
export interface AssembleInput {
  app: string;
  manifest: Manifest;
  manifestHash: Hash;
  /** The tier declared for the change (protocol §4). */
  tier: Tier;
  /** Purposes whose declaration changed against the manifest the change is based on. */
  changedPurposes: ReadonlySet<string>;
  effectiveAt: Timestamp;
  now: Timestamp;
}

function invalid(code: string, detail: string, extensions: Record<string, unknown>): HttpProblem {
  return new HttpProblem("invalid_manifest", { detail, extensions: { code, ...extensions } });
}

/** Resolves and stores the texts of the outlines; returns rendered hash by written hash. */
async function render(
  store: Store,
  settings: Settings,
  input: AssembleInput,
  outlines: readonly DocumentOutline[],
): Promise<Map<Hash, Hash>> {
  const wanted = [...new Set(outlines.flatMap((outline) => outline.sections.map((s) => s.hash)))];
  const stored = new Map((await store.getSections(wanted)).map((row) => [row.hash, row]));
  const absent = wanted.filter((hash) => !stored.has(hash));
  if (absent.length > 0) {
    throw invalid("missing_section", "The text of a referenced section is not known.", {
      sections: absent,
    });
  }
  const variables = { ...settings.variables, "app.id": input.app };
  const rendered = new Map<Hash, Hash>();
  const fresh: SectionInput[] = [];
  const unresolved = new Set<string>();
  for (const [hash, row] of stored) {
    const { text, missing } = resolveTemplate(row.text, variables);
    for (const name of missing) unresolved.add(name);
    const normalized = normalizeSectionText(text);
    const renderedHash = normalized === row.text ? hash : await hashSection(normalized);
    rendered.set(hash, renderedHash);
    if (renderedHash !== hash) {
      fresh.push({
        hash: renderedHash,
        text: normalized,
        owner: row.owner,
        app: row.app,
        source: hash,
        createdAt: input.now,
      });
    }
  }
  if (unresolved.size > 0) {
    throw invalid(
      "unresolved_variable",
      "A section uses a template variable the deployment has no value for.",
      { variables: [...unresolved].toSorted() },
    );
  }
  await store.putSections(fresh);
  return rendered;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * Creates the pending policy versions of a change: one per document, locale and region of the
 * deployment that has at least one section.
 *
 * - Tier of a version: the declared tier if the document changed in any locale or region (its
 *   list of section texts differs from the published version for the same locale and region, or
 *   the declaration of one of its purposes changed), otherwise `editorial`. All versions of one
 *   document get the same tier, because they share the document's revision: a change that is
 *   breaking in one locale must not be published as editorial through another. A document the
 *   app publishes for the first time is at least `additive`.
 * - The app's other pending versions are rejected as superseded. Approved versions stay, but a
 *   batch that lost a version this way never comes into force (see `batchStatus`).
 * - A version that is already stored is never written again.
 * - Answers `invalid_manifest` when no document results (every deployment needs a privacy
 *   notice), when a section's text is unknown, or when a template variable has no value.
 */
export async function assembleVersions(
  store: Store,
  settings: Settings,
  input: AssembleInput,
): Promise<PolicyVersionRow[]> {
  const outlines = outlineDocuments(
    input.manifest,
    await store.listPlacements(),
    settings.locales,
    settings.regions,
  );
  if (outlines.length === 0) {
    throw invalid(
      "no_document",
      "No section results in a document. Declare a section for at least one purpose.",
      {},
    );
  }
  const rendered = await render(store, settings, input, outlines);
  const published = await store.listPolicyVersions(input.app, { state: "published" });

  // A changed declaration changes the documents the purpose belongs to, whether or not the
  // purpose has a section of its own there: a breaking change to a `contract` purpose asks for
  // the terms to be accepted again even if the terms' text stays as it is.
  const changedDocuments = new Set(
    input.manifest.purposes
      .filter((purpose) => input.changedPurposes.has(purpose.id))
      .flatMap((purpose) => documentsOfPurpose(purpose)),
  );
  const rows: PolicyVersionRow[] = [];
  for (const outline of outlines) {
    const sections = [...new Set(outline.sections.map((s) => rendered.get(s.hash) ?? s.hash))];
    const ofDocument = published.filter((row) => row.version.document === outline.document);
    const current = ofDocument.findLast(
      (row) => row.version.locale === outline.locale && row.version.region === outline.region,
    );
    const changed =
      current === undefined ||
      !sameList(current.version.sections, sections) ||
      changedDocuments.has(outline.document);
    let tier: Tier = changed ? input.tier : "editorial";
    if (ofDocument.length === 0 && compareTiers(tier, "additive") < 0) tier = "additive";
    const version = v.parse(PolicyVersionSchema, {
      v: 0,
      document: outline.document,
      locale: outline.locale,
      region: outline.region,
      sections,
      manifest: input.manifestHash,
      effectiveAt: input.effectiveAt,
    });
    rows.push({
      id: await policyVersionId(version),
      app: input.app,
      version,
      state: "pending",
      tier,
      // Set below, once the tier of the document is known.
      revision: 1,
      createdAt: input.now,
      approvedAt: null,
      approvedBy: null,
      publishedAt: null,
      rejectedAt: null,
      rejectedBy: null,
    });
  }

  const documentTiers = new Map<string, Tier>();
  for (const row of rows) {
    const { document } = row.version;
    documentTiers.set(document, maxTier([documentTiers.get(document) ?? "editorial", row.tier]));
  }
  for (const row of rows) row.tier = documentTiers.get(row.version.document) ?? row.tier;
  for (const row of rows) {
    const revision = Math.max(
      0,
      ...published
        .filter((other) => other.version.document === row.version.document)
        .map((other) => other.revision),
    );
    // Provisional; publication sets the final value (see `revisionOnPublication`).
    row.revision = row.tier === "breaking" && revision > 0 ? revision + 1 : Math.max(revision, 1);
  }

  const ids = new Set(rows.map((row) => row.id));
  for (const pending of await store.listPolicyVersions(input.app, { state: "pending" })) {
    if (ids.has(pending.id)) continue;
    await store.transitionPolicyVersion(pending.id, "pending", {
      state: "rejected",
      rejectedAt: input.now,
      rejectedBy: SUPERSEDED,
    });
  }
  const result: PolicyVersionRow[] = [];
  for (const row of rows) {
    // Two submissions of the same change at once both get here; only one creates the row, and
    // the other reads what is stored.
    const existing = (await store.createPolicyVersion(row))
      ? null
      : await store.getPolicyVersion(row.id);
    if (existing === null) {
      result.push(row);
    } else if (existing.state === "pending" || existing.state === "approved") {
      // The very same version was submitted before and is still on its way: keep it.
      result.push(existing);
    } else {
      throw new HttpProblem("conflict", {
        detail: `The same version was submitted before and is ${existing.state}. Choose another effective date.`,
        extensions: { policyVersion: existing.id },
      });
    }
  }
  return result;
}
