/**
 * The example's tables. `users` is application data; `grants` stands in for the app's grant
 * state; `lineage` keeps the framework's lineage records, one row per subject and processor run.
 */
export const SCHEMA: readonly string[] = [
  "CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL, locale TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS grants (subject TEXT NOT NULL, purpose TEXT NOT NULL, PRIMARY KEY (subject, purpose))",
  "CREATE TABLE IF NOT EXISTS lineage (processor TEXT NOT NULL, purpose TEXT NOT NULL, subject TEXT NOT NULL, outcome TEXT NOT NULL, sources TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS lineage_subject ON lineage (subject)",
];

/** Creates the tables if they do not exist. */
export async function ensureSchema(db: D1Database): Promise<void> {
  await db.batch(SCHEMA.map((statement) => db.prepare(statement)));
}
