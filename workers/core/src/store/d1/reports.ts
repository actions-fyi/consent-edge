/**
 * Proofs of consent and what the middleware reports, in D1 (architecture: `consent_proofs`,
 * `findings`, `drift_reports`, `csp_violations`).
 *
 * Reports are deduplicated: a row is one thing seen, with how often and from when to when. Rows
 * travel as one JSON parameter per statement, so a full report costs one statement.
 */
import type { ConsentProof, DriftReport, Finding, Hash } from "@consentedge/schema";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import { consentProofs, cspViolations, driftReports, findings } from "../schema.ts";
import type { ProofStore, ReportStore } from "../store.ts";
import type { CspViolationRecord, DriftRecord, FindingRecord, ReportFilter } from "../types.ts";
import { jsonList, statement, type Db } from "./db.ts";

/** The proof part of the store on D1. */
export function proofStore(db: Db): ProofStore {
  return {
    async putProof(proof) {
      await db
        .insert(consentProofs)
        .values({
          app: proof.app,
          event: proof.event,
          subject: proof.subject,
          proof: JSON.stringify(proof.proof),
          receipt: proof.receipt,
          createdAt: proof.createdAt,
        })
        .onConflictDoNothing()
        .run();
    },

    async getProof(app, event) {
      const row = await db
        .select()
        .from(consentProofs)
        .where(and(eq(consentProofs.app, app), eq(consentProofs.event, event)))
        .get();
      if (!row) return null;
      return {
        app: row.app,
        event: row.event as Hash,
        subject: row.subject,
        proof: JSON.parse(row.proof) as ConsentProof,
        receipt: row.receipt,
        createdAt: row.createdAt,
      };
    },

    async proofsOf(app, events) {
      if (events.length === 0) return new Set();
      const rows = await db
        .select({ event: consentProofs.event })
        .from(consentProofs)
        .where(and(eq(consentProofs.app, app), sql`${consentProofs.event} IN ${jsonList(events)}`))
        .all();
      return new Set(rows.map((row) => row.event));
    },

    async deleteProofs(app, subject) {
      const removed = await db
        .delete(consentProofs)
        .where(and(eq(consentProofs.app, app), eq(consentProofs.subject, subject)))
        .returning({ event: consentProofs.event })
        .all();
      return removed.length;
    },
  };
}

function limitOf(filter: ReportFilter): number {
  return Math.min(1000, Math.max(1, filter.limit ?? 200));
}

/** `count` and the two times of a row that is seen again. */
const SEEN_AGAIN = `count = count + excluded.count,
         first_seen_at = min(first_seen_at, excluded.first_seen_at),
         last_seen_at = max(last_seen_at, excluded.last_seen_at)`;

/** The report part of the store on D1. */
export function reportStore(db: Db): ReportStore {
  return {
    async recordFindings(app, rows, cap) {
      if (rows.length === 0) return;
      await statement(
        db,
        `INSERT INTO findings (key, app, kind, decision, name, pattern, declaration, host, path,
                               source, directive, count, first_seen_at, last_seen_at)
         SELECT value ->> 'key', ?, value ->> 'kind', value ->> 'decision', value ->> 'name',
                value ->> 'pattern', value ->> 'declaration', value ->> 'host',
                value ->> '$.where.path', value ->> '$.where.source',
                value ->> '$.where.directive', value ->> 'count', value ->> 'firstSeenAt',
                value ->> 'seenAt'
         FROM json_each(?) AS entry
         WHERE (entry.value ->> 'key') IN (SELECT key FROM findings WHERE app = ?)
            OR (SELECT count(*) FROM findings
                WHERE app = ? AND source = entry.value ->> '$.where.source') + entry.key < ?
         ON CONFLICT (key) DO UPDATE SET ${SEEN_AGAIN}`,
        app,
        JSON.stringify(rows),
        app,
        app,
        cap,
      ).run();
    },

    async recordDrift(app, rows, cap) {
      if (rows.length === 0) return;
      await statement(
        db,
        `INSERT INTO drift_reports (key, app, kind, method, path, declarations, policy_version,
                                    count, first_seen_at, last_seen_at)
         SELECT value ->> 'key', ?, value ->> 'kind', value ->> 'method', value ->> 'path',
                value -> 'declarations', value ->> 'policyVersion', value ->> 'count',
                value ->> 'firstSeenAt', value ->> 'seenAt'
         FROM json_each(?) AS entry
         WHERE (entry.value ->> 'key') IN (SELECT key FROM drift_reports WHERE app = ?)
            OR (SELECT count(*) FROM drift_reports WHERE app = ?) + entry.key < ?
         ON CONFLICT (key) DO UPDATE SET ${SEEN_AGAIN}`,
        app,
        JSON.stringify(rows),
        app,
        app,
        cap,
      ).run();
    },

    async recordCspViolations(app, rows, cap) {
      if (rows.length === 0) return;
      await statement(
        db,
        `INSERT INTO csp_violations (key, app, directive, host, path, keyword, page, enforced,
                                     count, first_seen_at, last_seen_at)
         SELECT value ->> 'key', ?, value ->> 'directive', value ->> 'host', value ->> 'path',
                value ->> 'keyword', value ->> 'page', value ->> 'enforced', value ->> 'count',
                value ->> 'firstSeenAt', value ->> 'seenAt'
         FROM json_each(?) AS entry
         WHERE (entry.value ->> 'key') IN (SELECT key FROM csp_violations WHERE app = ?)
            OR (SELECT count(*) FROM csp_violations WHERE app = ?) + entry.key < ?
         ON CONFLICT (key) DO UPDATE SET ${SEEN_AGAIN}`,
        app,
        JSON.stringify(rows),
        app,
        app,
        cap,
      ).run();
    },

    async pruneReports(before) {
      let removed = 0;
      for (const table of [findings, driftReports, cspViolations]) {
        const gone = await db
          .delete(table)
          .where(lt(table.lastSeenAt, before))
          .returning({ key: table.key })
          .all();
        removed += gone.length;
      }
      return removed;
    },

    async deleteFindings(filter) {
      const gone = await db
        .delete(findings)
        .where(
          and(
            eq(findings.app, filter.app),
            filter.source === undefined ? undefined : eq(findings.source, filter.source),
            filter.decision === undefined ? undefined : eq(findings.decision, filter.decision),
          ),
        )
        .returning({ key: findings.key })
        .all();
      return gone.length;
    },

    async listFindings(filter = {}) {
      const rows = await db
        .select()
        .from(findings)
        .where(
          and(
            filter.app === undefined ? undefined : eq(findings.app, filter.app),
            filter.kind === undefined ? undefined : eq(findings.kind, filter.kind),
            filter.decision === undefined ? undefined : eq(findings.decision, filter.decision),
            filter.source === undefined ? undefined : eq(findings.source, filter.source),
          ),
        )
        .orderBy(desc(findings.lastSeenAt), findings.key)
        .limit(limitOf(filter))
        .all();
      return rows.map((row) => {
        const record: FindingRecord = {
          key: row.key,
          app: row.app,
          kind: row.kind as Finding["kind"],
          decision: row.decision as Finding["decision"],
          where: { path: row.path, source: row.source as Finding["where"]["source"] },
          count: row.count,
          firstSeenAt: row.firstSeenAt,
          lastSeenAt: row.lastSeenAt,
        };
        if (row.name !== null) record.name = row.name;
        if (row.pattern !== null) record.pattern = row.pattern;
        if (row.declaration !== null) record.declaration = row.declaration;
        if (row.host !== null) record.host = row.host;
        if (row.directive !== null) record.where.directive = row.directive;
        return record;
      });
    },

    async listDrift(filter = {}) {
      const rows = await db
        .select()
        .from(driftReports)
        .where(
          and(
            filter.app === undefined ? undefined : eq(driftReports.app, filter.app),
            filter.kind === undefined ? undefined : eq(driftReports.kind, filter.kind),
          ),
        )
        .orderBy(desc(driftReports.lastSeenAt), driftReports.key)
        .limit(limitOf(filter))
        .all();
      return rows.map((row): DriftRecord => ({
        key: row.key,
        app: row.app,
        kind: row.kind as DriftReport["kind"],
        method: row.method,
        path: row.path,
        declarations: JSON.parse(row.declarations) as string[],
        policyVersion: row.policyVersion,
        count: row.count,
        firstSeenAt: row.firstSeenAt,
        lastSeenAt: row.lastSeenAt,
      }));
    },

    async listCspViolations(filter = {}) {
      const rows = await db
        .select()
        .from(cspViolations)
        .where(filter.app === undefined ? undefined : eq(cspViolations.app, filter.app))
        .orderBy(desc(cspViolations.lastSeenAt), cspViolations.key)
        .limit(limitOf(filter))
        .all();
      return rows.map((row) => {
        const record: CspViolationRecord = {
          key: row.key,
          app: row.app,
          directive: row.directive,
          page: row.page,
          enforced: row.enforced,
          count: row.count,
          firstSeenAt: row.firstSeenAt,
          lastSeenAt: row.lastSeenAt,
        };
        if (row.host !== null) record.host = row.host;
        if (row.path !== null) record.path = row.path;
        if (row.keyword !== null) record.keyword = row.keyword;
        return record;
      });
    },

    async deleteFinding(key) {
      const removed = await db
        .delete(findings)
        .where(eq(findings.key, key))
        .returning({ key: findings.key })
        .all();
      return removed.length > 0;
    },

    async deleteDrift(key) {
      const removed = await db
        .delete(driftReports)
        .where(eq(driftReports.key, key))
        .returning({ key: driftReports.key })
        .all();
      return removed.length > 0;
    },
  };
}
