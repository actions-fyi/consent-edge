/**
 * The slowly changing state every decision needs: the published manifest, the published document
 * revisions and the time of the last reconciliation. Read from D1 in one batch and reused for a
 * short time, so that an entitlement check costs one further round trip.
 */
import type { Hash, Manifest, Purpose, Timestamp } from "@consentedge/schema";
import type { Context } from "../context.ts";
import { META, setMetaStatement } from "../db/meta.ts";

/** A published policy version as core announced it (`policy.published`). */
export interface DocumentVersion {
  document: string;
  locale: string;
  region: string;
  policy: Hash;
  /** The document revision (see the schema package's README, choice 25). */
  revision: number;
  manifest: Hash;
  effectiveAt: Timestamp;
}

/** The state shared by all subjects. */
export interface Snapshot {
  /** The published manifest; `null` while none is known. */
  manifest: Manifest | null;
  /** Its hash; `null` for no manifest, or for the compiled-in one used as a stand-in. */
  manifestHash: Hash | null;
  /** The published purposes by ID. */
  purposes: ReadonlyMap<string, Purpose>;
  documents: readonly DocumentVersion[];
  /** Epoch milliseconds of the last complete sync; `null` if there was none. */
  reconciledAt: number | null;
  /** Epoch milliseconds of the creation of the SDK's tables. */
  installedAt: number;
}

interface StoredManifest {
  hash: Hash;
  publishedAt: Timestamp;
  manifest: Manifest;
}

const KEY = "snapshot";

/** Loads the snapshot, from the instance's cache if it is fresh. */
export async function loadSnapshot(ctx: Context): Promise<Snapshot> {
  const cached = ctx.cache.get(KEY) as { at: number; value: Snapshot } | undefined;
  const now = ctx.now();
  if (cached && now - cached.at >= 0 && now - cached.at < ctx.cacheTtlMs) return cached.value;

  await ctx.ready();
  const [meta, documents] = await ctx.db.batch<Record<string, unknown>>([
    ctx.db
      .prepare(`SELECT key, value FROM ${ctx.t.meta} WHERE key IN (?, ?, ?)`)
      .bind(META.manifest, META.reconciledAt, META.installedAt),
    ctx.db.prepare(
      `SELECT document, locale, region, policy, revision, manifest, effective_at AS effectiveAt
       FROM ${ctx.t.documents}`,
    ),
  ]);
  const values = new Map(
    (meta?.results ?? []).map((row) => [row["key"] as string, row["value"] as string]),
  );
  const stored = values.get(META.manifest);
  const published = stored === undefined ? undefined : (JSON.parse(stored) as StoredManifest);
  const manifest =
    published?.manifest ??
    (ctx.options.useCompiledManifestUntilSynced ? ctx.generated.manifest : null);
  const reconciledAt = values.get(META.reconciledAt);
  const installedAt = values.get(META.installedAt);
  const value: Snapshot = {
    manifest,
    manifestHash: published?.hash ?? null,
    purposes: new Map((manifest?.purposes ?? []).map((purpose) => [purpose.id, purpose])),
    documents: (documents?.results ?? []) as unknown as DocumentVersion[],
    reconciledAt: reconciledAt === undefined ? null : Date.parse(reconciledAt),
    installedAt: installedAt === undefined ? now : Date.parse(installedAt),
  };
  ctx.cache.set(KEY, { at: now, value });
  return value;
}

/** Drops the cached snapshot after a write to what it holds. */
export function invalidateSnapshot(ctx: Context): void {
  ctx.cache.delete(KEY);
}

/** Stores the published manifest as core reported it. */
export async function savePublishedManifest(
  ctx: Context,
  published: { manifest: Manifest; hash: Hash; publishedAt: Timestamp },
): Promise<void> {
  await ctx.ready();
  const value: StoredManifest = {
    hash: published.hash,
    publishedAt: published.publishedAt,
    manifest: published.manifest,
  };
  await setMetaStatement(ctx, META.manifest, JSON.stringify(value)).run();
  invalidateSnapshot(ctx);
}

/**
 * Stores a published policy version. An older `effectiveAt` never replaces a newer one, so
 * webhooks may arrive in any order.
 */
export async function saveDocumentVersion(ctx: Context, version: DocumentVersion): Promise<void> {
  await ctx.ready();
  await ctx.db
    .prepare(
      `INSERT INTO ${ctx.t.documents}
         (document, locale, region, policy, revision, manifest, effective_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT (document, locale, region) DO UPDATE SET
         policy = excluded.policy, revision = excluded.revision,
         manifest = excluded.manifest, effective_at = excluded.effective_at
       WHERE excluded.effective_at >= ${ctx.t.documents}.effective_at`,
    )
    .bind(
      version.document,
      version.locale,
      version.region,
      version.policy,
      version.revision,
      version.manifest,
      version.effectiveAt,
    )
    .run();
  invalidateSnapshot(ctx);
}

/** Records that a complete sync with core has just finished. */
export async function markReconciled(ctx: Context): Promise<void> {
  await setMetaStatement(ctx, META.reconciledAt, new Date(ctx.now()).toISOString()).run();
  invalidateSnapshot(ctx);
}

/** The current revision of a document: the highest one core has announced. */
export function documentRevision(snapshot: Snapshot, document: string): number | undefined {
  let revision: number | undefined;
  for (const version of snapshot.documents) {
    if (version.document === document && (revision === undefined || version.revision > revision)) {
      revision = version.revision;
    }
  }
  return revision;
}

/**
 * The published version of a document for a locale and region. Without both, the only version of
 * the document if there is exactly one; otherwise `undefined`.
 */
export function documentVersion(
  snapshot: Snapshot,
  document: string,
  where: { locale?: string | undefined; region?: string | undefined } = {},
): DocumentVersion | undefined {
  const candidates = snapshot.documents.filter(
    (version) =>
      version.document === document &&
      (where.locale === undefined || version.locale === where.locale) &&
      (where.region === undefined || version.region === where.region),
  );
  return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * True when the app has not reconciled with core for longer than the configured limit (legal
 * mapping C7). Until the first complete sync the limit counts from the creation of the tables.
 */
export function reconciliationOverdue(ctx: Context, snapshot: Snapshot): boolean {
  if (ctx.reconciliationLimitMs === null) return false;
  return ctx.now() - (snapshot.reconciledAt ?? snapshot.installedAt) > ctx.reconciliationLimitMs;
}
