/**
 * Holdings (protocol §7, "Holdings and deletion"): whenever labelled data is stored or sent out,
 * the SDK notes whose it is, under which declaration, where it went and what finds it again.
 * Never the value. Holdings are kept by ownership: they are found by the owner party.
 */
import {
  formatSubject,
  HoldingRefSchema,
  HoldingTargetSchema,
  holdingKey,
  normalizeHost,
  PROTOCOL_VERSION,
  toTimestamp,
  type Holding,
  type HoldingsDocument,
  type HoldingTarget,
  type SubjectId,
  type SubjectKind,
} from "@consentedge/schema";
import * as v from "valibot";
import { ConfigurationError } from "./errors.ts";
import type { Instance } from "./instance.ts";
import type { Scope } from "./scope.ts";
import { chunks } from "./state/events.ts";

/**
 * The reference of a holding when nothing names the data at the target: a message without a
 * reference of its own, an outbound request the app gave no reference for, a row a write did not
 * name by its key. The holding then says that something is held there, not which.
 */
export const NO_REF = "-";

/** Most statements in one D1 batch. */
const BATCH = 90;

/** A holding before it is dated. */
export type Held = Omit<Holding, "heldAt">;

/** The target of a store, named as the data-path graph names it: the store's ID. */
export function storeTarget(id: string): HoldingTarget {
  return { kind: "store", name: id };
}

/** The target of an outbound host, in its normalised spelling; `undefined` for an address. */
export function hostTarget(host: string): HoldingTarget | undefined {
  const name = normalizeHost(host);
  return name === undefined ? undefined : { kind: "host", name };
}

/** True when a name can be the target of a holding. */
export function isTarget(target: HoldingTarget): boolean {
  return v.is(HoldingTargetSchema, target);
}

/** A reference the SDK derived from a key: the key, or {@link NO_REF} when it cannot be one. */
export function refOf(key: unknown): string {
  return v.is(HoldingRefSchema, key) ? key : NO_REF;
}

/** Checks a reference the app gave. Throws a `ConfigurationError`; the reference is not repeated. */
export function requireRef(ref: string): string {
  if (!v.is(HoldingRefSchema, ref)) {
    throw new ConfigurationError(
      "A reference is 1 to 512 characters without control characters: an identifier, not the value",
    );
  }
  return ref;
}

/**
 * The owner of data a store keeps under a subject's opaque ID; `undefined` when the ID is not
 * one, so that nothing names an owner.
 */
export function ownerOf(inst: Instance, kind: SubjectKind, id: unknown): SubjectId | undefined {
  if (typeof id !== "string") return undefined;
  try {
    return kind === "device"
      ? formatSubject({ kind, id })
      : formatSubject({ kind, app: inst.app, id });
  } catch {
    return undefined;
  }
}

/**
 * The owner of data that is written in a scope and that its place does not name an owner for:
 * the party of the scope. `undefined` without a party: the data is then about nobody.
 */
export function scopeOwner(scope: Scope): SubjectId | undefined {
  return scope.party?.subject;
}

/** Keeps holdings: one per key (`holdingKey`), dated now. Keeping one again renews its time. */
export async function keepHoldings(inst: Instance, held: readonly Held[]): Promise<void> {
  const unique = [...new Map(held.map((entry) => [holdingKey(entry), entry])).values()];
  if (unique.length === 0) return;
  await inst.ready();
  const heldAt = toTimestamp(inst.now());
  const statements = unique.map((entry) =>
    inst.db
      .prepare(
        `INSERT INTO ${inst.t.holdings} (subject, declaration, target_kind, target_name, ref, held_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (subject, declaration, target_kind, target_name, ref)
         DO UPDATE SET held_at = ?6`,
      )
      .bind(
        entry.subject,
        entry.declaration,
        entry.target.kind,
        entry.target.name,
        entry.ref,
        heldAt,
      ),
  );
  await Promise.all(chunks(statements, BATCH).map((batch) => inst.db.batch(batch)));
}

/** Drops one holding: the data it names is gone. */
export async function dropHolding(inst: Instance, held: Held): Promise<void> {
  await inst.ready();
  await inst.db
    .prepare(
      `DELETE FROM ${inst.t.holdings}
       WHERE subject = ? AND declaration = ? AND target_kind = ? AND target_name = ? AND ref = ?`,
    )
    .bind(held.subject, held.declaration, held.target.kind, held.target.name, held.ref)
    .run();
}

/**
 * Drops the holdings at a target that the app deleted itself: those with the reference, or
 * those of one owner.
 */
export async function dropHoldingsAt(
  inst: Instance,
  target: HoldingTarget,
  where: { ref: string } | { subject: SubjectId },
): Promise<void> {
  await inst.ready();
  const [column, value] = "ref" in where ? ["ref", where.ref] : ["subject", where.subject];
  await inst.db
    .prepare(
      `DELETE FROM ${inst.t.holdings}
       WHERE target_kind = ? AND target_name = ? AND ${column} = ?`,
    )
    .bind(target.kind, target.name, value)
    .run();
}

/** Drops the holdings of a declaration at a target that were last kept before `cutoff`. */
export async function dropHoldingsBefore(
  inst: Instance,
  target: HoldingTarget,
  declaration: string,
  cutoff: number,
): Promise<void> {
  await inst.ready();
  await inst.db
    .prepare(
      `DELETE FROM ${inst.t.holdings}
       WHERE target_kind = ? AND target_name = ? AND declaration = ? AND held_at < ?`,
    )
    .bind(target.kind, target.name, declaration, toTimestamp(cutoff))
    .run();
}

interface Row {
  subject: string;
  declaration: string;
  target_kind: HoldingTarget["kind"];
  target_name: string;
  ref: string;
  held_at: string;
}

/**
 * The holdings of one owner, sorted by `holdingKey`: all of them, or those of the declarations
 * given.
 */
export async function holdingsOfSubject(
  inst: Instance,
  subject: SubjectId,
  declarations?: readonly string[],
): Promise<Holding[]> {
  await inst.ready();
  const { results } = await inst.db
    .prepare(`SELECT * FROM ${inst.t.holdings} WHERE subject = ?`)
    .bind(subject)
    .all<Row>();
  const wanted = declarations === undefined ? undefined : new Set(declarations);
  return results
    .filter((row) => wanted === undefined || wanted.has(row.declaration))
    .map((row): Holding => ({
      subject: row.subject,
      declaration: row.declaration,
      target: { kind: row.target_kind, name: row.target_name },
      ref: row.ref,
      heldAt: row.held_at as Holding["heldAt"],
    }))
    .toSorted(
      (a, b) => Number(holdingKey(a) > holdingKey(b)) - Number(holdingKey(a) < holdingKey(b)),
    );
}

/**
 * The app's answer to "what do you hold of this party" (protocol §7): the party's holdings as a
 * `HoldingsDocument`.
 */
export async function holdingsDocument(
  inst: Instance,
  subject: SubjectId,
): Promise<HoldingsDocument> {
  return {
    v: PROTOCOL_VERSION,
    app: inst.app,
    subject,
    generatedAt: toTimestamp(inst.now()),
    holdings: await holdingsOfSubject(inst, subject),
  };
}
