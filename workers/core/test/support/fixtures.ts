/**
 * Builders for the records the tests seed and send.
 */
import {
  hashManifest,
  ManifestSchema,
  policyVersionId,
  PolicyVersionSchema,
} from "@consentedge/schema";
import type { EventInput, Hash, Instrument, Manifest, Tier } from "@consentedge/schema";
import * as v from "valibot";
import type { PolicyVersionRow, Store } from "../../src/store/index.ts";

/** A well-formed hash made of one hex digit repeated. */
export function h(digit: string): Hash {
  return `sha256:${digit.repeat(64)}` as Hash;
}

/** A protocol timestamp `offsetMs` from now. */
export function at(offsetMs = 0): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

/** A purpose declaration with the given name and instrument. */
export function purpose(
  app: string,
  name: string,
  instrument: Instrument,
  revision = 1,
): Manifest["purposes"][number] {
  return {
    id: `${app}/${name}`,
    class: "personal",
    owner: "person",
    instrument,
    optional: instrument === "consent",
    revision,
    data: { "contact.email": ["use"] },
    recipients: [],
    section: { path: `sections/${name}.md`, hash: h("5") },
  };
}

/** A manifest of `app` with one purpose per instrument the tests use. */
export function manifestOf(
  app: string,
  purposes: Manifest["purposes"] = [
    purpose(app, "newsletter", "consent"),
    purpose(app, "account", "contract"),
    purpose(app, "analytics", "legitimate_interest"),
    purpose(app, "invoices", "legal_obligation"),
    purpose(app, "hosting", "processor_agreement"),
  ],
  commit = "4f1c2ab",
): Manifest {
  return v.parse(ManifestSchema, { v: 0, app, commit, purposes, stores: [], lowering: [] });
}

/** Stores a manifest, publishes it and enables its purposes. Returns its hash. */
export async function publish(store: Store, manifest: Manifest, when = at(-60_000)): Promise<Hash> {
  const hash = await hashManifest(manifest);
  await store.saveManifest({ hash, manifest, submittedAt: when });
  await store.publishManifest(manifest.app, hash, when);
  for (const declared of manifest.purposes) await store.setPurposeEnabled(declared.id, true, when);
  return hash;
}

/** A published policy version of a document, as a row that is not stored yet. */
export async function documentRow(
  app: string,
  document: string,
  options: { revision?: number; tier?: Tier; effectiveAt?: string; locale?: string } = {},
): Promise<PolicyVersionRow> {
  const effectiveAt = options.effectiveAt ?? at(-60_000);
  const version = v.parse(PolicyVersionSchema, {
    v: 0,
    document,
    locale: options.locale ?? "en",
    region: "EU",
    sections: [h("a")],
    manifest: h("7"),
    effectiveAt,
  });
  return {
    id: await policyVersionId(version),
    app,
    version,
    state: "published",
    tier: options.tier ?? "additive",
    revision: options.revision ?? 1,
    createdAt: effectiveAt,
    approvedAt: effectiveAt,
    approvedBy: null,
    publishedAt: effectiveAt,
    rejectedAt: null,
    rejectedBy: null,
    // Announced already: the scheduled job has nothing to tell the app about a fixture.
    announcedAt: effectiveAt,
  };
}

/** Stores a published policy version of a document. Returns its row. */
export async function publishDocument(
  store: Store,
  app: string,
  document: string,
  options: { revision?: number; tier?: Tier; effectiveAt?: string; locale?: string } = {},
): Promise<PolicyVersionRow> {
  const row = await documentRow(app, document, options);
  await store.createPolicyVersion(row);
  return row;
}

type Granted = Extract<EventInput, { type: "granted" }>;

/** A `granted` event of a person of `app` for `<app>/newsletter`; `change` overrides members. */
export function granted(app: string, person: string, change: Partial<Granted> = {}): Granted {
  const subject = `person:${app}/${person}`;
  return {
    v: 0,
    type: "granted",
    subject,
    actor: subject,
    authority: ["consent.manage"],
    purpose: `${app}/newsletter`,
    revision: 1,
    occurredAt: at(-10_000),
    origin: "app",
    ...change,
  };
}

/** A `withdrawn` event matching {@link granted}. */
export function withdrawn(
  app: string,
  person: string,
  change: Partial<Extract<EventInput, { type: "withdrawn" }>> = {},
): EventInput {
  return { ...granted(app, person), ...change, type: "withdrawn" };
}
