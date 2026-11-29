/**
 * Opens the flow facade for one request or queue batch: the entitlement hook backed by the
 * grants table, and a lineage recorder that is flushed to D1 afterwards.
 */
import { memoryLineage, type Flow, type LineageRecord } from "../../src/index.ts";
import { app } from "./app.ts";
import { isEntitled } from "./grants.ts";
import type { ExampleManifest } from "./manifest.ts";

/** The example's facade type. */
export type ExampleFlow = Flow<ExampleManifest>;

function rows(record: LineageRecord): [string, string][] {
  const ran: [string, string][] = Array.isArray(record.subjects)
    ? record.subjects.map((subject: string) => [subject, "ran"])
    : [];
  return [...ran, ...record.skipped.map((subject): [string, string] => [subject, "skipped"])];
}

/** Writes lineage records to the `lineage` table: one row per subject and processor run. */
export async function flushLineage(
  db: D1Database,
  records: readonly LineageRecord[],
): Promise<void> {
  const insert = db.prepare(
    "INSERT INTO lineage (processor, purpose, subject, outcome, sources) VALUES (?1, ?2, ?3, ?4, ?5)",
  );
  const statements = records.flatMap((record) =>
    rows(record).map(([subject, outcome]) =>
      insert.bind(record.processor, record.purpose, subject, outcome, record.sources.join(",")),
    ),
  );
  if (statements.length > 0) await db.batch(statements);
}

/**
 * Runs `handler` with the facade, then stores the lineage it produced. This is the one place of
 * the converted routes that touches `env`.
 */
export async function withFlow<T>(
  env: Env,
  handler: (flow: ExampleFlow) => Promise<T>,
): Promise<T> {
  const lineage = memoryLineage();
  const flow = app.open(env, {
    entitled: (subject, purpose) => isEntitled(env.DB, subject, purpose),
    record: lineage.record,
  });
  try {
    return await handler(flow);
  } finally {
    await flushLineage(env.DB, lineage.records);
  }
}
