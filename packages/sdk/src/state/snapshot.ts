/**
 * The slowly changing state every decision needs: the published manifest, the published document
 * revisions and the time of the last reconciliation. Read from D1 in one batch and reused for a
 * short time, so that an entitlement check costs one further round trip.
 */
import type {
  DeploymentState,
  Hash,
  Manifest,
  Purpose,
  Tier,
  Timestamp,
} from "@consentedge/schema";
import type { Context } from "../context.ts";
import { META, setMetaStatement } from "../db/meta.ts";

/** A published policy version as core announced it (`policy.published`). */
export interface DocumentVersion {
  document: string;
  locale: string;
  region: string;
  policy: Hash;
  /** The document revision (protocol §5, "Document revision"). */
  revision: number;
  manifest: Hash;
  effectiveAt: Timestamp;
  /** Tier of the change that created the version (protocol §4); absent if core never said. */
  tier?: Tier | null | undefined;
  /**
   * Subjects who have seen no version of the document that took effect at or after this moment
   * are due a notice; absent if core never said.
   */
  noticeFrom?: Timestamp | null | undefined;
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
  /** When each policy version the app ever learned of took effect, by ID. */
  policies: ReadonlyMap<string, Timestamp>;
  /**
   * The purposes the deployment has enabled, as core last reported them (protocol §8); `null`
   * while core has not been asked yet.
   */
  enabled: ReadonlySet<string> | null;
  /** The skew window in force (protocol §6): the deployment's, or the configured one before the first sync. */
  skewWindowMs: number;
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
  const [meta, documents, policies] = await ctx.db.batch<Record<string, unknown>>([
    ctx.db
      .prepare(`SELECT key, value FROM ${ctx.t.meta} WHERE key IN (?, ?, ?, ?)`)
      .bind(META.manifest, META.reconciledAt, META.installedAt, META.deployment),
    ctx.db.prepare(
      `SELECT document, locale, region, policy, revision, manifest, effective_at AS effectiveAt,
              tier, notice_from AS noticeFrom
       FROM ${ctx.t.documents}`,
    ),
    ctx.db.prepare(`SELECT policy, effective_at AS effectiveAt FROM ${ctx.t.policies}`),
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
  const storedDeployment = values.get(META.deployment);
  const deployment =
    storedDeployment === undefined ? undefined : (JSON.parse(storedDeployment) as DeploymentState);
  const value: Snapshot = {
    manifest,
    manifestHash: published?.hash ?? null,
    purposes: new Map((manifest?.purposes ?? []).map((purpose) => [purpose.id, purpose])),
    documents: (documents?.results ?? []) as unknown as DocumentVersion[],
    policies: new Map(
      (policies?.results ?? []).map((row) => [
        row["policy"] as string,
        row["effectiveAt"] as Timestamp,
      ]),
    ),
    enabled: deployment ? new Set(deployment.enabledPurposes) : null,
    skewWindowMs: deployment ? deployment.skewWindowSeconds * 1000 : ctx.skewWindowMs,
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
 * Stores what the deployment decides (which purposes are enabled, the skew window) as core
 * reported it with the published manifest. Returns whether it changed.
 */
export async function saveDeployment(ctx: Context, deployment: DeploymentState): Promise<boolean> {
  await ctx.ready();
  const value = JSON.stringify({
    enabledPurposes: deployment.enabledPurposes.toSorted(),
    skewWindowSeconds: deployment.skewWindowSeconds,
  });
  const row = await ctx.db
    .prepare(`SELECT value FROM ${ctx.t.meta} WHERE key = ?`)
    .bind(META.deployment)
    .first<{ value: string }>();
  if (row?.value === value) return false;
  await setMetaStatement(ctx, META.deployment, value).run();
  invalidateSnapshot(ctx);
  return true;
}

/**
 * Stores a published policy version. An older `effectiveAt` never replaces a newer one, so
 * webhooks may arrive in any order. Every version is also remembered by ID with its effective
 * date, to tell later when the version a subject saw took effect.
 */
export async function saveDocumentVersion(ctx: Context, version: DocumentVersion): Promise<void> {
  await ctx.ready();
  await ctx.db.batch([
    ctx.db
      .prepare(
        `INSERT INTO ${ctx.t.documents}
           (document, locale, region, policy, revision, manifest, effective_at, tier, notice_from)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT (document, locale, region) DO UPDATE SET
           policy = excluded.policy, revision = excluded.revision,
           manifest = excluded.manifest, effective_at = excluded.effective_at,
           tier = excluded.tier, notice_from = excluded.notice_from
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
        version.tier ?? null,
        version.noticeFrom ?? null,
      ),
    ctx.db
      .prepare(
        `INSERT OR IGNORE INTO ${ctx.t.policies} (policy, document, effective_at) VALUES (?, ?, ?)`,
      )
      .bind(version.policy, version.document, version.effectiveAt),
  ]);
  invalidateSnapshot(ctx);
}

/**
 * From when on a subject must have seen a version of the document, or be shown it: the latest
 * such moment core named for any of the document's versions. `undefined` when core never said;
 * the document then counts as seen once any version of it was.
 */
export function noticeFrom(snapshot: Snapshot, document: string): Timestamp | undefined {
  let from: Timestamp | undefined;
  for (const version of snapshot.documents) {
    if (version.document !== document) continue;
    const named = version.noticeFrom;
    if (named !== undefined && named !== null && (from === undefined || named > from)) from = named;
  }
  return from;
}

/** True when the deployment has the purpose enabled (protocol §8), as far as the app knows. */
export function purposeEnabled(ctx: Context, snapshot: Snapshot, purpose: Purpose): boolean {
  if (ctx.disabledPurposes.has(purpose.id)) return false;
  if (snapshot.enabled !== null) return snapshot.enabled.has(purpose.id);
  // Core has not said yet. With the compiled-in manifest as a stand-in (development without
  // core) everything is on. With a published manifest, a purpose is as core starts it: required
  // ones on, optional ones off (protocol §4: "new optional purposes start switched off").
  return snapshot.manifestHash === null || !purpose.optional;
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
