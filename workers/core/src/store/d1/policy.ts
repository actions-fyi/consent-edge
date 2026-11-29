/**
 * Manifests, sections and policy versions in D1 (architecture: `manifests`, `sections`,
 * `policy_versions`; plus `purposes`, the index of every purpose an app declared).
 */
import type { Hash, Manifest, PolicyVersion, PolicyVersionState, Tier } from "@consentedge/schema";
import { and, asc, desc, eq, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { manifests, policyVersions, purposes, sectionPlacements, sections } from "../schema.ts";
import type { PolicyStore } from "../store.ts";
import type {
  ManifestRecord,
  PlacementRecord,
  PolicyVersionRow,
  SectionOwner,
  SectionRecord,
} from "../types.ts";
import { jsonList, jsonRows, statement, type Db } from "./db.ts";

function toManifest(row: typeof manifests.$inferSelect): ManifestRecord {
  return {
    hash: row.hash as Hash,
    app: row.app,
    manifest: JSON.parse(row.body) as Manifest,
    tier: row.tier as Tier | null,
    minimumTier: row.minimumTier as Tier | null,
    submittedAt: row.submittedAt,
    publishedAt: row.publishedAt,
  };
}

function toSection(row: typeof sections.$inferSelect): SectionRecord {
  return {
    hash: row.hash as Hash,
    text: row.text,
    owner: row.owner as SectionOwner,
    app: row.app,
    source: row.source as Hash | null,
    createdAt: row.createdAt,
  };
}

function toPlacement(row: typeof sectionPlacements.$inferSelect): PlacementRecord {
  return {
    id: row.id,
    owner: row.owner as PlacementRecord["owner"],
    app: row.app,
    document: row.document,
    locale: row.locale,
    regions: row.regions === null ? null : (JSON.parse(row.regions) as string[]),
    position: row.position as PlacementRecord["position"],
    sort: row.sort,
    hash: row.hash as Hash,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toPolicyVersion(row: typeof policyVersions.$inferSelect): PolicyVersionRow {
  return {
    id: row.id as Hash,
    app: row.app,
    version: JSON.parse(row.body) as PolicyVersion,
    state: row.state as PolicyVersionState,
    tier: row.tier as Tier,
    revision: row.revision,
    createdAt: row.createdAt,
    approvedAt: row.approvedAt,
    approvedBy: row.approvedBy,
    publishedAt: row.publishedAt,
    rejectedAt: row.rejectedAt,
    rejectedBy: row.rejectedBy,
    announcedAt: row.announcedAt,
  };
}

/** The manifest and policy part of the store on D1. */
export function policyStore(db: Db): PolicyStore {
  return {
    async saveManifest(input) {
      const { manifest } = input;
      const declared = manifest.purposes.map((purpose) => ({ purpose: purpose.id }));
      await db.$client.batch([
        statement(
          db,
          `INSERT INTO manifests (hash, app, "commit", body, tier, minimum_tier, submitted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (hash) DO NOTHING`,
          input.hash,
          manifest.app,
          manifest.commit,
          JSON.stringify(manifest),
          input.tier ?? null,
          input.minimumTier ?? null,
          input.submittedAt,
        ),
        statement(
          db,
          `INSERT INTO purposes (app, purpose, first_manifest, created_at)
           SELECT ?, value ->> 'purpose', ?, ? FROM json_each(?) WHERE true
           ON CONFLICT (app, purpose) DO NOTHING`,
          manifest.app,
          input.hash,
          input.submittedAt,
          JSON.stringify(declared),
        ),
      ]);
    },

    async getManifest(hash) {
      const row = await db.select().from(manifests).where(eq(manifests.hash, hash)).get();
      return row ? toManifest(row) : null;
    },

    async publishManifest(app, hash, at) {
      const updated = await db
        .update(manifests)
        .set({ publishedAt: at })
        .where(and(eq(manifests.hash, hash), eq(manifests.app, app)))
        .returning({ hash: manifests.hash })
        .all();
      return updated.length > 0;
    },

    async getPublishedManifest(app) {
      const row = await db
        .select()
        .from(manifests)
        .where(and(eq(manifests.app, app), isNotNull(manifests.publishedAt)))
        .orderBy(desc(manifests.publishedAt), desc(manifests.submittedAt), desc(manifests.hash))
        .limit(1)
        .get();
      return row ? toManifest(row) : null;
    },

    async putSections(rows) {
      if (rows.length === 0) return;
      await db.run(sql`
        INSERT INTO sections (hash, text, owner, app, source, created_at)
        SELECT value ->> 'hash', value ->> 'text', value ->> 'owner', value ->> 'app',
               value ->> 'source', value ->> 'createdAt'
        FROM ${jsonRows(rows)} WHERE true
        ON CONFLICT (hash) DO NOTHING`);
    },

    async getSections(hashes) {
      if (hashes.length === 0) return [];
      const rows = await db
        .select()
        .from(sections)
        .where(sql`${sections.hash} IN ${jsonList(hashes)}`)
        .orderBy(asc(sections.hash))
        .all();
      return rows.map(toSection);
    },

    async createPolicyVersion(row) {
      const created = await db
        .insert(policyVersions)
        .values({
          id: row.id,
          app: row.app,
          document: row.version.document,
          locale: row.version.locale,
          region: row.version.region,
          manifest: row.version.manifest,
          body: JSON.stringify(row.version),
          effectiveAt: row.version.effectiveAt,
          createdAt: row.createdAt,
          state: row.state,
          tier: row.tier,
          revision: row.revision,
          approvedAt: row.approvedAt,
          approvedBy: row.approvedBy,
          publishedAt: row.publishedAt,
          rejectedAt: row.rejectedAt,
          rejectedBy: row.rejectedBy ?? null,
          announcedAt: row.announcedAt ?? null,
        })
        .onConflictDoNothing({ target: policyVersions.id })
        .returning({ id: policyVersions.id })
        .all();
      return created.length > 0;
    },

    async publishBatch(publication) {
      const moves = publication.versions.map((version) =>
        statement(
          db,
          `UPDATE policy_versions SET state = 'published', published_at = ?, revision = ?
           WHERE id = ? AND app = ? AND state = 'approved' RETURNING id`,
          publication.publishedAt,
          version.revision,
          version.id,
          publication.app,
        ),
      );
      const more: D1PreparedStatement[] = [];
      if (publication.manifest) {
        more.push(
          statement(
            db,
            `UPDATE manifests SET published_at = ? WHERE hash = ? AND app = ?`,
            publication.manifest.at,
            publication.manifest.hash,
            publication.app,
          ),
        );
      }
      if (publication.purposeSettings.length > 0) {
        more.push(
          statement(
            db,
            `INSERT INTO purpose_settings (purpose, enabled, updated_at)
             SELECT value ->> 'purpose', value ->> 'enabled', ? FROM json_each(?) WHERE true
             ON CONFLICT (purpose) DO NOTHING`,
            publication.manifest?.at ?? publication.publishedAt,
            JSON.stringify(publication.purposeSettings),
          ),
        );
      }
      const results = await db.$client.batch<{ id: string }>([...moves, ...more]);
      return results
        .slice(0, moves.length)
        .flatMap((result) => result.results.map((row) => row.id as Hash));
    },

    async markAnnounced(id, at) {
      const updated = await db
        .update(policyVersions)
        .set({ announcedAt: at })
        .where(and(eq(policyVersions.id, id), isNull(policyVersions.announcedAt)))
        .returning({ id: policyVersions.id })
        .all();
      return updated.length > 0;
    },

    async clearAnnounced(id) {
      await db
        .update(policyVersions)
        .set({ announcedAt: null })
        .where(eq(policyVersions.id, id))
        .run();
    },

    async publishedRevisions(app) {
      const rows = await db.all<{ purpose: string; revision: number }>(sql`
        SELECT purpose.value ->> 'id' AS purpose, MAX(purpose.value ->> 'revision') AS revision
        FROM manifests, json_each(manifests.body, '$.purposes') AS purpose
        WHERE manifests.app = ${app} AND manifests.published_at IS NOT NULL
        GROUP BY 1`);
      return Object.fromEntries(rows.map((row) => [row.purpose, Number(row.revision)]));
    },

    async getPolicyVersion(id) {
      const row = await db.select().from(policyVersions).where(eq(policyVersions.id, id)).get();
      return row ? toPolicyVersion(row) : null;
    },

    async listPolicyVersions(app, filter = {}) {
      const rows = await db
        .select()
        .from(policyVersions)
        .where(
          and(
            eq(policyVersions.app, app),
            filter.document === undefined
              ? undefined
              : eq(policyVersions.document, filter.document),
            filter.state === undefined ? undefined : eq(policyVersions.state, filter.state),
          ),
        )
        .orderBy(asc(policyVersions.effectiveAt), asc(policyVersions.id))
        .all();
      return rows.map(toPolicyVersion);
    },

    async findPolicyVersions(filter = {}) {
      const rows = await db
        .select()
        .from(policyVersions)
        .where(
          and(
            filter.app === undefined ? undefined : eq(policyVersions.app, filter.app),
            filter.document === undefined
              ? undefined
              : eq(policyVersions.document, filter.document),
            filter.state === undefined ? undefined : eq(policyVersions.state, filter.state),
            filter.manifest === undefined
              ? undefined
              : eq(policyVersions.manifest, filter.manifest),
            filter.effectiveUntil === undefined
              ? undefined
              : lte(policyVersions.effectiveAt, filter.effectiveUntil),
            filter.unannounced === true
              ? and(eq(policyVersions.state, "published"), isNull(policyVersions.announcedAt))
              : undefined,
          ),
        )
        .orderBy(
          asc(policyVersions.effectiveAt),
          asc(policyVersions.createdAt),
          asc(policyVersions.id),
        )
        .all();
      return rows.map(toPolicyVersion);
    },

    async transitionPolicyVersion(id, from, to) {
      const updated = await db
        .update(policyVersions)
        .set({
          state: to.state,
          ...(to.revision === undefined ? {} : { revision: to.revision }),
          ...(to.approvedAt === undefined ? {} : { approvedAt: to.approvedAt }),
          ...(to.approvedBy === undefined ? {} : { approvedBy: to.approvedBy }),
          ...(to.publishedAt === undefined ? {} : { publishedAt: to.publishedAt }),
          ...(to.rejectedAt === undefined ? {} : { rejectedAt: to.rejectedAt }),
          ...(to.rejectedBy === undefined ? {} : { rejectedBy: to.rejectedBy }),
        })
        .where(and(eq(policyVersions.id, id), eq(policyVersions.state, from)))
        .returning({ id: policyVersions.id })
        .all();
      return updated.length > 0;
    },

    async getSectionsBySource(sources) {
      if (sources.length === 0) return [];
      const rows = await db
        .select()
        .from(sections)
        .where(sql`${sections.source} IN ${jsonList(sources)}`)
        .orderBy(asc(sections.hash))
        .all();
      return rows.map(toSection);
    },

    async listPlacements() {
      const rows = await db
        .select()
        .from(sectionPlacements)
        .orderBy(
          asc(sectionPlacements.document),
          desc(sectionPlacements.position),
          asc(sectionPlacements.sort),
          asc(sectionPlacements.id),
        )
        .all();
      return rows.map(toPlacement);
    },

    async getPlacement(id) {
      const row = await db
        .select()
        .from(sectionPlacements)
        .where(eq(sectionPlacements.id, id))
        .get();
      return row ? toPlacement(row) : null;
    },

    async putPlacement(placement) {
      const values = {
        owner: placement.owner,
        app: placement.app,
        document: placement.document,
        locale: placement.locale,
        regions: placement.regions === null ? null : JSON.stringify(placement.regions),
        position: placement.position,
        sort: placement.sort,
        hash: placement.hash,
        updatedAt: placement.updatedAt,
      };
      await db
        .insert(sectionPlacements)
        .values({ id: placement.id, createdAt: placement.createdAt, ...values })
        .onConflictDoUpdate({ target: sectionPlacements.id, set: values })
        .run();
    },

    async deletePlacement(id) {
      const removed = await db
        .delete(sectionPlacements)
        .where(eq(sectionPlacements.id, id))
        .returning({ id: sectionPlacements.id })
        .all();
      return removed.length > 0;
    },

    async knownPurposes(app, names) {
      if (names.length === 0) return new Set();
      const rows = await db
        .select({ purpose: purposes.purpose })
        .from(purposes)
        .where(and(eq(purposes.app, app), sql`${purposes.purpose} IN ${jsonList(names)}`))
        .all();
      return new Set(rows.map((row) => row.purpose));
    },

    async knownDocuments(app, names) {
      if (names.length === 0) return new Set();
      const rows = await db
        .selectDistinct({ document: policyVersions.document })
        .from(policyVersions)
        .where(
          and(eq(policyVersions.app, app), sql`${policyVersions.document} IN ${jsonList(names)}`),
        )
        .all();
      return new Set(rows.map((row) => row.document));
    },
  };
}
