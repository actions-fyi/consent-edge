/**
 * Policy versions in D1 (architecture: `policies`; protocol §6). Rows are only ever added and
 * moved through their lifecycle; nothing is deleted and no content is changed.
 */
import type { PolicyVersion } from "@consentedge/schema";
import { PROTOCOL_VERSION } from "@consentedge/schema";
import { and, asc, desc, eq, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { policies } from "../schema.ts";
import type { PolicyStore } from "../store.ts";
import type { PolicyRow, StoredComparison } from "../types.ts";
import { isUniqueViolation, type Db } from "./db.ts";

function toRow(row: typeof policies.$inferSelect): PolicyRow {
  const version: PolicyVersion = {
    v: PROTOCOL_VERSION,
    app: row.app,
    number: row.number,
    source: row.source as PolicyVersion["source"],
    locale: row.locale,
    root: row.root as PolicyVersion["root"],
    categories: JSON.parse(row.categories) as PolicyVersion["categories"],
    declarations: JSON.parse(row.declarations) as PolicyVersion["declarations"],
    ownSection: row.ownSection,
    variables:
      row.variables === null ? null : (JSON.parse(row.variables) as Record<string, string>),
    state: row.state as PolicyVersion["state"],
    tier: row.tier as PolicyVersion["tier"],
    comparedWith: row.comparedWith,
    createdAt: row.createdAt,
    approvedAt: row.approvedAt,
    effectiveAt: row.effectiveAt,
  };
  return {
    version,
    content: row.content,
    comparison: JSON.parse(row.comparison) as StoredComparison,
    approvedBy: row.approvedBy,
    inForceAt: row.inForceAt,
    rejectedAt: row.rejectedAt,
    rejectedBy: row.rejectedBy,
    supersededAt: row.supersededAt,
    announcedAt: row.announcedAt,
  };
}

/** The condition that selects one version of one app. */
function one(app: string, number: number) {
  return and(eq(policies.app, app), eq(policies.number, number));
}

/** The policy part of the store on D1. */
export function policyStore(db: Db): PolicyStore {
  return {
    async createPolicy(input) {
      try {
        await db.batch([
          db.insert(policies).values({
            app: input.app,
            number: input.number,
            root: input.root,
            source: input.source,
            locale: input.locale,
            content: input.content,
            categories: JSON.stringify(input.categories),
            declarations: JSON.stringify(input.declarations),
            ownSection: input.ownSection,
            state: "pending",
            tier: input.tier,
            comparedWith: input.comparedWith,
            comparison: JSON.stringify(input.comparison),
            createdAt: input.createdAt,
          }),
          // A later version takes the place of the ones that still waited (protocol §6).
          db
            .update(policies)
            .set({ state: "superseded", supersededAt: input.createdAt })
            .where(
              and(
                eq(policies.app, input.app),
                eq(policies.state, "pending"),
                lt(policies.number, input.number),
              ),
            ),
        ]);
        return true;
      } catch (error) {
        if (isUniqueViolation(error)) return false;
        throw error;
      }
    },

    async getPolicy(app, number) {
      const row = await db.select().from(policies).where(one(app, number)).get();
      return row ? toRow(row) : null;
    },

    async latestPolicy(app) {
      const row = await db
        .select()
        .from(policies)
        .where(eq(policies.app, app))
        .orderBy(desc(policies.number))
        .limit(1)
        .get();
      return row ? toRow(row) : null;
    },

    async policyInForce(app) {
      const row = await db
        .select()
        .from(policies)
        .where(and(eq(policies.app, app), eq(policies.state, "in_force")))
        .orderBy(desc(policies.number))
        .limit(1)
        .get();
      return row ? toRow(row) : null;
    },

    async listPolicies(app) {
      const rows = await db
        .select()
        .from(policies)
        .where(eq(policies.app, app))
        .orderBy(desc(policies.number))
        .all();
      return rows.map(toRow);
    },

    async findPolicies(search = {}) {
      const rows = await db
        .select()
        .from(policies)
        .where(
          and(
            search.app === undefined ? undefined : eq(policies.app, search.app),
            search.state === undefined ? undefined : eq(policies.state, search.state),
            search.effectiveUntil === undefined
              ? undefined
              : lte(policies.effectiveAt, search.effectiveUntil),
            search.unannounced === true
              ? and(eq(policies.state, "in_force"), isNull(policies.announcedAt))
              : undefined,
          ),
        )
        .orderBy(asc(policies.effectiveAt), asc(policies.app), asc(policies.number))
        .all();
      return rows.map(toRow);
    },

    async approvePolicy(app, number, approval) {
      const moved = await db
        .update(policies)
        .set({
          state: "approved",
          variables: JSON.stringify(approval.variables),
          approvedBy: approval.approvedBy,
          approvedAt: approval.approvedAt,
          effectiveAt: approval.effectiveAt,
        })
        .where(and(one(app, number), eq(policies.state, "pending")))
        .returning({ number: policies.number })
        .all();
      return moved.length > 0;
    },

    async rejectPolicy(app, number, by, at) {
      const moved = await db
        .update(policies)
        .set({ state: "rejected", rejectedBy: by, rejectedAt: at })
        // A pending version, or an approved one that is not in force yet.
        .where(and(one(app, number), inArray(policies.state, ["pending", "approved"])))
        .returning({ number: policies.number })
        .all();
      return moved.length > 0;
    },

    async enforcePolicy(app, number, at) {
      const [moved] = await db.batch([
        db
          .update(policies)
          .set({ state: "in_force", inForceAt: at })
          .where(and(one(app, number), eq(policies.state, "approved")))
          .returning({ number: policies.number }),
        // Runs in the same transaction, after the statement above: it sees its result.
        db
          .update(policies)
          .set({ state: "superseded", supersededAt: at })
          .where(
            and(
              eq(policies.app, app),
              ne(policies.number, number),
              or(
                eq(policies.state, "in_force"),
                and(inArray(policies.state, ["pending", "approved"]), lt(policies.number, number)),
              ),
              // Only when the version did come into force.
              sql`EXISTS (SELECT 1 FROM policies AS target
                          WHERE target.app = ${app} AND target.number = ${number}
                            AND target.state = 'in_force')`,
            ),
          ),
      ]);
      return moved.length > 0;
    },

    async supersedePolicy(app, number, at) {
      const moved = await db
        .update(policies)
        .set({ state: "superseded", supersededAt: at })
        .where(and(one(app, number), inArray(policies.state, ["pending", "approved"])))
        .returning({ number: policies.number })
        .all();
      return moved.length > 0;
    },

    async markAnnounced(app, number, at) {
      const marked = await db
        .update(policies)
        .set({ announcedAt: at })
        .where(and(one(app, number), isNull(policies.announcedAt)))
        .returning({ number: policies.number })
        .all();
      return marked.length > 0;
    },

    async clearAnnounced(app, number) {
      await db.update(policies).set({ announcedAt: null }).where(one(app, number)).run();
    },
  };
}
