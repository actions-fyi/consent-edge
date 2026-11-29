/**
 * What the app knows about one subject: its grants and its document-level events.
 */
import {
  computeAcceptance,
  type PartyState,
  type Purpose,
  type StoredEvent,
  type SubjectId,
} from "@consentedge/schema";
import type { Context } from "../context.ts";
import type { LocalGrant } from "./events.ts";

/** The local state of one subject. */
export interface Party {
  subject: SubjectId;
  /** Grants by purpose. */
  grants: ReadonlyMap<string, LocalGrant>;
  /** The subject's `accepted` and `notice_shown` events. */
  documentEvents: readonly StoredEvent[];
}

/** Loads the local state of several subjects in one round trip. */
export async function loadParties(ctx: Context, subjects: readonly SubjectId[]): Promise<Party[]> {
  await ctx.ready();
  if (subjects.length === 0) return [];
  const { db, t } = ctx;
  const results = await db.batch<Record<string, unknown>>(
    subjects.flatMap((subject) => [
      db
        .prepare(
          `SELECT purpose, state, revision, event, occurred_at AS occurredAt
           FROM ${t.grants} WHERE subject = ?`,
        )
        .bind(subject),
      db
        .prepare(
          `SELECT body FROM ${t.events}
           WHERE subject = ? AND type IN ('accepted', 'notice_shown')`,
        )
        .bind(subject),
    ]),
  );
  return subjects.map((subject, index) => ({
    subject,
    grants: new Map(
      (results[index * 2]?.results ?? []).map((row) => [
        row["purpose"] as string,
        row as unknown as LocalGrant,
      ]),
    ),
    documentEvents: (results[index * 2 + 1]?.results ?? []).map(
      (row) => JSON.parse(row["body"] as string) as StoredEvent,
    ),
  }));
}

/**
 * A party's state for one purpose, in the form the protocol's `entitled` function takes: the grant
 * read against the purpose's current revision, and the accepted revision of the covering document.
 */
export function partyState(
  party: Party,
  purpose: Purpose,
  document: string | undefined,
  documentRevision: number | undefined,
): PartyState {
  const grant = party.grants.get(purpose.id);
  const state: PartyState = {};
  if (grant) {
    state.grant = {
      state:
        grant.state === "granted" && grant.revision !== purpose.revision ? "outdated" : grant.state,
      revision: grant.revision,
    };
  }
  if (document !== undefined) {
    const acceptance = computeAcceptance(party.documentEvents, {
      document,
      // Without a published revision nothing can be accepted "at the current revision".
      currentRevision: documentRevision ?? 0,
    });
    state.acceptedRevision = acceptance.revision ?? null;
  }
  return state;
}
