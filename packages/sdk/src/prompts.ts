/**
 * Pending prompts: what the app has to show a subject at the next sign-in (protocol §4, effects of
 * the tiers). Computed from local state; the text comes from the sections compiled into the app.
 */
import {
  computeAcceptance,
  subjectKind,
  toTimestamp,
  type Hash,
  type Purpose,
  type PurposeId,
  type SubjectId,
} from "@consentedge/schema";
import type { Context } from "./context.ts";
import { loadCheckParties, type CheckOptions } from "./entitlements.ts";
import type { Party } from "./state/party.ts";
import { documentRevision, documentVersion, loadSnapshot } from "./state/snapshot.ts";

/** A section as a prompt shows it. */
export interface PromptSection {
  hash: Hash;
  /** Path of the section in the app's repository. */
  path: string;
  /**
   * The normalised text compiled into the app. Absent when the published section is not the one
   * this build of the app was compiled with.
   */
  text?: string;
}

/** Something the app has yet to ask or show a subject. */
export type PendingPrompt =
  | {
      /**
       * Ask for consent. `revised`: a breaking change made the earlier consent invalid, so ask
       * again. `required`: the purpose is not optional and was never answered.
       */
      kind: "consent";
      cause: "revised" | "required";
      /** Whose consent: the subject, or the organisation it acts within. */
      for: SubjectId;
      purpose: PurposeId;
      revision: number;
      section?: PromptSection;
    }
  | {
      /**
       * Tell the subject about an optional purpose it has not been told about. The purpose is off
       * and stays off until the subject switches it on. Call `markAnnounced` once shown.
       */
      kind: "announcement";
      for: SubjectId;
      purpose: PurposeId;
      revision: number;
      section?: PromptSection;
    }
  | {
      /** Ask to accept a document. `revised`: an earlier revision was accepted. */
      kind: "acceptance";
      cause: "first" | "revised";
      /** Who has to accept: the subject, or the organisation. */
      for: SubjectId;
      document: string;
      revision: number;
      /** The policy version for the requested locale and region, when exactly one is known. */
      policy?: Hash;
      /** The purposes that rest on this document. */
      purposes: PurposeId[];
      sections: PromptSection[];
    }
  | {
      /** Show a document the subject has not been shown. No answer is needed. */
      kind: "notice";
      for: SubjectId;
      document: string;
      policy?: Hash;
    };

/** Options of {@link pendingPrompts}. */
export interface PromptOptions extends CheckOptions {
  /** Locale and region of the subject, to pick the policy version of a document. */
  locale?: string;
  region?: string;
}

function section(ctx: Context, purpose: Purpose): PromptSection | undefined {
  if (!purpose.section) return undefined;
  const text = ctx.generated.sections[purpose.section.hash];
  return {
    hash: purpose.section.hash,
    path: purpose.section.path,
    ...(text === undefined ? {} : { text }),
  };
}

async function announced(ctx: Context, subjects: SubjectId[]): Promise<Set<string>> {
  const { results } = await ctx.db
    .prepare(
      `SELECT subject, purpose, revision FROM ${ctx.t.announced}
       WHERE subject IN (${subjects.map(() => "?").join(", ")})`,
    )
    .bind(...subjects)
    .all<{ subject: string; purpose: string; revision: number }>();
  return new Set(results.map((row) => `${row.subject}\n${row.purpose}\n${row.revision}`));
}

/**
 * What the app must show the subject at its next sign-in.
 *
 * - A consent-based purpose whose grant is for an older revision (a breaking change): ask again.
 * - A required consent-based purpose without any answer: ask.
 * - An optional consent-based purpose without any answer that the subject has not been told about
 *   (an additive change, or a new subject): announce it; it stays off.
 * - A document an instrument rests on (`contract`, `processor_agreement`,
 *   `confidentiality_terms`) that the responsible party has not accepted at its current revision:
 *   ask to accept.
 * - A notice document the subject has never been shown: show it.
 *
 * Withdrawn and objected purposes are not asked again. Purposes the deployment has switched off
 * and purposes outside the published manifest produce nothing. With `org`, the organisation's own
 * consents and acceptances are included, marked with `for`.
 */
export async function pendingPrompts(
  ctx: Context,
  subject: SubjectId,
  options: PromptOptions = {},
): Promise<PendingPrompt[]> {
  const [snapshot, parties] = await Promise.all([
    loadSnapshot(ctx),
    loadCheckParties(ctx, subject, options),
  ]);
  const prompts: PendingPrompt[] = [];
  const everyone: Party[] = parties.organisation
    ? [parties.subject, parties.organisation]
    : [parties.subject];
  const told = await announced(
    ctx,
    everyone.map((party) => party.subject),
  );
  const purposes = [...snapshot.purposes.values()].filter(
    (purpose) => !ctx.disabledPurposes.has(purpose.id),
  );

  for (const purpose of purposes) {
    if (purpose.instrument !== "consent") continue;
    for (const party of everyone) {
      const grant = party.grants.get(purpose.id);
      const shown = section(ctx, purpose);
      const base = {
        for: party.subject,
        purpose: purpose.id,
        revision: purpose.revision,
        ...(shown ? { section: shown } : {}),
      };
      if (grant?.state === "granted" && grant.revision !== purpose.revision) {
        prompts.push({ kind: "consent", cause: "revised", ...base });
      } else if (!grant && !purpose.optional) {
        prompts.push({ kind: "consent", cause: "required", ...base });
      } else if (!grant && !told.has(`${party.subject}\n${purpose.id}\n${purpose.revision}`)) {
        prompts.push({ kind: "announcement", ...base });
      }
    }
  }

  // Documents to accept, with the purposes that rest on each.
  const byDocument = new Map<string, Purpose[]>();
  for (const purpose of purposes) {
    const document = ctx.instrumentDocuments[purpose.instrument];
    if (document === undefined) continue;
    byDocument.set(document, [...(byDocument.get(document) ?? []), purpose]);
  }
  const where = { locale: options.locale, region: options.region };
  for (const [document, resting] of byDocument) {
    const revision = documentRevision(snapshot, document);
    // Without a published version there is nothing to accept yet; the purposes stay off.
    if (revision === undefined) continue;
    const policy = documentVersion(snapshot, document, where)?.policy;
    const subjectIsOrganisation = subjectKind(subject) === "organisation";
    // A contract binds each party; the two organisation instruments bind the organisation only.
    const personal = resting.some((purpose) => purpose.instrument === "contract");
    const responsible = everyone.filter(
      (party) => personal || subjectIsOrganisation || party !== parties.subject,
    );
    for (const party of responsible) {
      const acceptance = computeAcceptance(party.documentEvents, {
        document,
        currentRevision: revision,
      });
      if (acceptance.state === "accepted") continue;
      prompts.push({
        kind: "acceptance",
        cause: acceptance.state === "outdated" ? "revised" : "first",
        for: party.subject,
        document,
        revision,
        ...(policy === undefined ? {} : { policy }),
        purposes: resting.map((purpose) => purpose.id),
        sections: resting.flatMap((purpose) => section(ctx, purpose) ?? []),
      });
    }
  }

  for (const document of ctx.noticeDocuments) {
    if (documentRevision(snapshot, document) === undefined) continue;
    const seen = parties.subject.documentEvents.some(
      (event) =>
        (event.type === "notice_shown" || event.type === "accepted") && event.document === document,
    );
    if (seen) continue;
    const policy = documentVersion(snapshot, document, where)?.policy;
    prompts.push({
      kind: "notice",
      for: subject,
      document,
      ...(policy === undefined ? {} : { policy }),
    });
  }
  return prompts;
}

/**
 * Records that optional purposes were announced to a subject, so that `pendingPrompts` stops
 * listing them. Kept in the app's database only: it is a display state, not a protocol event.
 */
export async function markAnnounced(
  ctx: Context,
  subject: SubjectId,
  purposes: readonly PurposeId[],
): Promise<void> {
  await ctx.ready();
  const snapshot = await loadSnapshot(ctx);
  const nowIso = toTimestamp(ctx.now());
  const statements = purposes.flatMap((id) => {
    const purpose = snapshot.purposes.get(id);
    if (!purpose) return [];
    return ctx.db
      .prepare(
        `INSERT INTO ${ctx.t.announced} (subject, purpose, revision, announced_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (subject, purpose) DO UPDATE SET
           revision = excluded.revision, announced_at = excluded.announced_at`,
      )
      .bind(subject, purpose.id, purpose.revision, nowIso);
  });
  if (statements.length > 0) await ctx.db.batch(statements);
}
