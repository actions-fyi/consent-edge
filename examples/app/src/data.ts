/**
 * The shop's own tables and queries. This is the data the declarations in `privacy/stores.yaml`
 * describe: one table per declared store. Nothing here knows about consent; the routes ask the
 * SDK before they call a write.
 */

/**
 * The shop's schema. A real app would use D1 migrations (`wrangler d1 migrations`); the example
 * creates its tables at first use so that it runs without a setup step.
 */
const SCHEMA = [
  // Sign-in stub: who a session token belongs to.
  `CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id TEXT NOT NULL, org_id TEXT, org_admin INTEGER NOT NULL,
    expires_at TEXT NOT NULL)`,
  // Store d1:accounts.
  `CREATE TABLE IF NOT EXISTS accounts (
    user_id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  // Store d1:newsletter.
  `CREATE TABLE IF NOT EXISTS newsletter (
    user_id TEXT PRIMARY KEY, topics TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  // Store d1:page_views.
  `CREATE TABLE IF NOT EXISTS page_views (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, path TEXT NOT NULL,
    viewed_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS page_views_user ON page_views (user_id)`,
  // Store d1:team_notes.
  `CREATE TABLE IF NOT EXISTS team_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, org_id TEXT NOT NULL, author TEXT NOT NULL,
    note TEXT NOT NULL, written_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS team_notes_org ON team_notes (org_id)`,
  // Finished exports, until their download link expires.
  `CREATE TABLE IF NOT EXISTS exports (
    request TEXT PRIMARY KEY, key TEXT NOT NULL, body TEXT NOT NULL, expires_at TEXT NOT NULL)`,
];

const ready = new WeakMap<D1Database, Promise<unknown>>();

/** Creates the shop's tables if they are missing. Once per isolate and database. */
export function ensureSchema(db: D1Database): Promise<unknown> {
  let done = ready.get(db);
  if (!done) {
    done = db.batch(SCHEMA.map((sql) => db.prepare(sql.replace(/\s+/g, " "))));
    ready.set(db, done);
    done.catch(() => ready.delete(db));
  }
  return done;
}

/** A customer account. */
export interface Account {
  name: string;
  email: string;
}

/** Everything the shop holds about one person, by store. */
export async function personData(db: D1Database, user: string): Promise<Record<string, unknown>> {
  const [account, newsletter, views] = await db.batch<Record<string, unknown>>([
    db
      .prepare("SELECT name, email, updated_at AS updatedAt FROM accounts WHERE user_id = ?")
      .bind(user),
    db
      .prepare("SELECT topics, updated_at AS updatedAt FROM newsletter WHERE user_id = ?")
      .bind(user),
    db
      .prepare("SELECT path, viewed_at AS viewedAt FROM page_views WHERE user_id = ? ORDER BY id")
      .bind(user),
  ]);
  const subscription = newsletter?.results[0];
  return {
    "d1:accounts": account?.results[0] ?? null,
    "d1:newsletter": subscription
      ? { ...subscription, topics: JSON.parse(String(subscription["topics"])) as unknown }
      : null,
    "d1:page_views": views?.results ?? [],
  };
}

/** The notes of one organisation. */
export async function teamNotes(db: D1Database, org: string): Promise<Record<string, unknown>[]> {
  const { results } = await db
    .prepare(
      "SELECT author, note, written_at AS writtenAt FROM team_notes WHERE org_id = ? ORDER BY id",
    )
    .bind(org)
    .all();
  return results;
}
