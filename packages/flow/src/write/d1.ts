/**
 * D1 as a sink: a write accepts labelled values only.
 *
 * Rows read from a table are labelled from the schema tags alone, with every purpose the
 * manifest names for the column. A value may therefore be written to a column only if its label
 * permits all of those purposes; otherwise reading it back would grant purposes it never had.
 */
import { mustPermitAll } from "../envelope.ts";
import { FlowError } from "../errors.ts";
import { isCohort } from "../label.ts";
import { isLabelled, reveal, type AnyLabelled } from "../labelled.ts";
import { binding, type Runtime } from "../runtime.ts";
import type { Columns, D1Store } from "../stores.ts";

/**
 * Framework-internal: inserts or replaces the row whose subject key is `key` from labelled
 * values. Every value must be about that row's subject and nobody else.
 */
export async function d1Insert(
  runtime: Runtime,
  store: D1Store<string, Columns>,
  key: string | number,
  row: Readonly<Record<string, AnyLabelled>>,
): Promise<void> {
  const subjectKey = runtime.index.subjectKey(store.id);
  if (subjectKey === undefined) {
    throw new FlowError("definition_invalid", `${store.id} has no subject key to write by`);
  }
  const subject = store.subject(key);
  const columns = Object.keys(store.columns);
  const values = columns.map((name) => {
    const value = row[name];
    const column = store.columns[name];
    if (!isLabelled(value) || column === undefined) {
      throw new FlowError("not_labelled", `${store.id}: column ${name}`);
    }
    const where = `${store.id} column ${name}`;
    mustPermitAll(value.label, runtime.index.storeItem(store.id, column.item).purposes, where);
    if (!value.label.categories.includes(column.item)) {
      throw new FlowError("item_not_carried", `${where}: the value does not carry ${column.item}`);
    }
    const { subjects } = value.label;
    if (isCohort(subjects) || subjects.some((other) => other !== subject)) {
      throw new FlowError("not_own_data", `${where}: the value is about another subject`);
    }
    return reveal(value);
  });
  const names = [subjectKey, ...columns];
  await binding<D1Database>(runtime, store.binding)
    .prepare(
      `INSERT OR REPLACE INTO ${store.table} (${names.join(", ")}) VALUES (${names.map((_, i) => `?${i + 1}`).join(", ")})`,
    )
    .bind(key, ...values)
    .run();
}
