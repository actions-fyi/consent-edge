/**
 * D1 as a source: rows come back with each column labelled from its schema tag and the table's
 * subject key.
 */
import { FlowError } from "../errors.ts";
import type { Label } from "../label.ts";
import { seal, type AnyLabelled } from "../labelled.ts";
import { binding, type Runtime } from "../runtime.ts";
import type { Columns, D1Store } from "../stores.ts";

type AnyStore = D1Store<string, Columns>;
type RawRow = Record<string, unknown>;

interface Plan {
  readonly select: string;
  readonly subjectKey: string | undefined;
  /** Per column: its name and the part of the label that does not depend on the row. */
  readonly columns: readonly (readonly [string, Omit<Label, "subjects">])[];
}

const plans = new WeakMap<AnyStore, Plan>();
const NO_SUBJECTS: readonly string[] = Object.freeze([]);

function plan(runtime: Runtime, store: AnyStore): Plan {
  let made = plans.get(store);
  if (!made) {
    const subjectKey = runtime.index.subjectKey(store.id);
    const names = Object.keys(store.columns);
    const selected =
      subjectKey === undefined || names.includes(subjectKey) ? names : [...names, subjectKey];
    made = {
      select: `SELECT ${selected.join(", ")} FROM ${store.table}`,
      subjectKey,
      columns: Object.entries(store.columns).map(([name, column]) => {
        const base = runtime.index.storeItem(store.id, column.item);
        return [
          name,
          {
            class: base.class,
            owner: base.owner,
            categories: Object.freeze([column.item]),
            purposes: base.purposes,
            sources: Object.freeze([store.id]),
            lineage: NO_SUBJECTS,
          },
        ] as const;
      }),
    };
    plans.set(store, made);
  }
  return made;
}

function label(store: AnyStore, made: Plan, raw: RawRow): Record<string, AnyLabelled> {
  let subjects = NO_SUBJECTS;
  if (made.subjectKey !== undefined) {
    const key = raw[made.subjectKey];
    if (typeof key !== "string" && typeof key !== "number") {
      throw new FlowError("definition_invalid", `${store.id}: a row has no subject key`);
    }
    subjects = Object.freeze([store.subject(key)]);
  }
  const row: Record<string, AnyLabelled> = {};
  for (const [name, base] of made.columns) {
    row[name] = seal(raw[name], Object.freeze({ ...base, subjects }));
  }
  return row;
}

/** Framework-internal: the row whose subject key is `key`, labelled; `undefined` if none. */
export async function d1Get(
  runtime: Runtime,
  store: AnyStore,
  key: string | number,
): Promise<Record<string, AnyLabelled> | undefined> {
  const made = plan(runtime, store);
  if (made.subjectKey === undefined) {
    throw new FlowError("definition_invalid", `${store.id} has no subject key to look up by`);
  }
  const raw = await binding<D1Database>(runtime, store.binding)
    .prepare(`${made.select} WHERE ${made.subjectKey} = ?1 LIMIT 1`)
    .bind(key)
    .first<RawRow>();
  return raw ? label(store, made, raw) : undefined;
}

/** Framework-internal: up to `limit` rows, each labelled. */
export async function d1All(
  runtime: Runtime,
  store: AnyStore,
  limit: number,
): Promise<Record<string, AnyLabelled>[]> {
  const made = plan(runtime, store);
  const { results } = await binding<D1Database>(runtime, store.binding)
    .prepare(`${made.select} LIMIT ?1`)
    .bind(limit)
    .all<RawRow>();
  return results.map((raw) => label(store, made, raw));
}
