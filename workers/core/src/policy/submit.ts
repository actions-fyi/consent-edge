/**
 * Manifest submission (protocol §10: "Submit a manifest with its sections. Creates pending policy
 * versions"; §4 for the tier check).
 */
import {
  computeMinimumTier,
  hashManifest,
  hashSection,
  ManifestSubmitRequestSchema,
  normalizeSectionText,
  tierAtLeast,
  timestampMs,
  toTimestamp,
  validateManifest,
} from "@consentedge/schema";
import type { ManifestSubmitResponse, PolicyVersionRecord, SectionText } from "@consentedge/schema";
import { HttpProblem } from "../http/problem.ts";
import { parseInput, withoutReceived } from "../http/validate.ts";
import type { ManifestRecord, PolicyVersionRow, SectionInput, Store } from "../store/index.ts";
import { assembleVersions } from "./assemble.ts";
import { batchOf } from "./lifecycle.ts";
import { loadSettings } from "./settings.ts";

/** A policy version as the protocol reports it. */
export function toRecord(row: PolicyVersionRow): PolicyVersionRecord {
  return { id: row.id, version: row.version, state: row.state, revision: row.revision };
}

/** What a new change is compared with and may not overtake. */
export interface ChangeBase {
  /** The manifest that is, or is about to be, in force; null for an app's first manifest. */
  manifest: ManifestRecord | null;
  /** New versions take effect no earlier than this: the latest approved effective date, or now. */
  notBefore: number;
}

/**
 * The manifest a change is based on: the one behind the app's approved versions that take effect
 * last, because it will be in force before the change can be; otherwise the published manifest
 * (protocol §4: "compares the new manifest with the last published one").
 */
export async function changeBase(store: Store, app: string, now: number): Promise<ChangeBase> {
  // Sorted by effective date, then by when they were created: the last one is the newest change.
  // Only a batch that is approved as a whole will come into force.
  let approved: PolicyVersionRow | undefined;
  for (const row of (await store.findPolicyVersions({ app, state: "approved" })).toReversed()) {
    if ((await batchOf(store, row)).state === "approved") {
      approved = row;
      break;
    }
  }
  if (approved) {
    return {
      manifest: await store.getManifest(approved.version.manifest),
      notBefore: Math.max(now, timestampMs(approved.version.effectiveAt)),
    };
  }
  return { manifest: await store.getPublishedManifest(app), notBefore: now };
}

function invalid(code: string, detail: string, extensions: Record<string, unknown>): HttpProblem {
  return new HttpProblem("invalid_manifest", { detail, extensions: { code, ...extensions } });
}

async function checkedSections(
  app: string,
  sections: readonly SectionText[],
  now: string,
): Promise<SectionInput[]> {
  const rows: SectionInput[] = [];
  const wrong: number[] = [];
  for (const [index, section] of sections.entries()) {
    if ((await hashSection(section.text)) !== section.hash) wrong.push(index);
    rows.push({
      hash: section.hash,
      text: normalizeSectionText(section.text),
      owner: "app",
      app,
      createdAt: now,
    });
  }
  if (wrong.length > 0) {
    throw invalid("section_hash_mismatch", "A section's hash is not the hash of its text.", {
      issues: wrong.map((index) => ({
        path: `sections.${index}.hash`,
        message: "Not the hash of the normalised text",
      })),
    });
  }
  return rows;
}

/**
 * Takes a submission for `app`: validates the manifest, verifies each section's hash against its
 * normalised text, computes the minimum tier against the manifest the change is based on, refuses
 * a lower declared tier (`tier_too_low`) or a violated revision rule, stores manifest and
 * sections, and creates the pending policy versions.
 *
 * Submitting the manifest that is already in force (or approved to be) creates nothing and
 * answers with that manifest's versions, so a repeated CI run is harmless.
 */
export async function submitManifest(
  store: Store,
  app: string,
  body: unknown,
  now: number,
): Promise<{ response: ManifestSubmitResponse; created: boolean }> {
  const candidate = (body as { manifest?: unknown } | null)?.manifest;
  const validation = validateManifest(candidate);
  if (!validation.ok) {
    throw invalid("invalid", "The manifest is not valid.", {
      issues: validation.errors.map(({ code, path, message }) => ({
        code,
        path: `manifest${path ? `.${path}` : ""}`,
        message: withoutReceived(message),
      })),
    });
  }
  const request = parseInput(ManifestSubmitRequestSchema, body, "submission");
  const { manifest } = request;
  if (manifest.app !== app) {
    throw invalid("app_mismatch", "The manifest belongs to another app.", {});
  }
  const at = toTimestamp(now);
  const sections = await checkedSections(app, request.sections, at);
  const hash = await hashManifest(manifest);
  const base = await changeBase(store, app, now);
  const tier = computeMinimumTier(base.manifest?.manifest ?? null, manifest, {
    history: await store.publishedRevisions(app),
  });
  const response = (rows: readonly PolicyVersionRow[]): ManifestSubmitResponse => ({
    manifest: hash,
    tier: { declared: request.tier, minimum: tier.tier },
    policyVersions: rows.map(toRecord),
    review: tier.review,
  });

  if (base.manifest?.hash === hash) {
    const existing = await store.findPolicyVersions({ app, manifest: hash });
    return {
      response: response(existing.filter((row) => row.state !== "rejected")),
      created: false,
    };
  }
  if (tier.errors.length > 0) {
    throw invalid("revision_rule", "The change violates the revision rules.", {
      errors: tier.errors,
    });
  }
  if (!tierAtLeast(request.tier, tier.tier)) {
    throw new HttpProblem("tier_too_low", {
      detail: `The change is ${tier.tier}, but ${request.tier} was declared.`,
      extensions: { declared: request.tier, minimum: tier.tier, reasons: tier.reasons },
    });
  }

  await store.putSections(sections);
  const requested = request.effectiveAt === undefined ? now : timestampMs(request.effectiveAt);
  const rows = await assembleVersions(store, await loadSettings(store), {
    app,
    manifest,
    manifestHash: hash,
    tier: request.tier,
    changedPurposes: new Set(tier.purposes.map((purpose) => purpose.purpose)),
    effectiveAt: toTimestamp(Math.max(requested, base.notBefore)),
    now: at,
  });
  // Last, so that a submission refused during assembly leaves no manifest behind.
  await store.saveManifest({
    hash,
    manifest,
    tier: request.tier,
    minimumTier: tier.tier,
    submittedAt: at,
  });
  return { response: response(rows), created: true };
}
