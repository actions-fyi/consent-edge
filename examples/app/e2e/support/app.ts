/**
 * The app's own database, as the shop's operator could look at it: the local D1 of the app
 * Worker of this run, read with `wrangler d1 execute`. The tests use it to see that labelled
 * rows are really gone; the browser cannot tell.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { RUN_DIR } from "./ports.ts";
import { APP_ROOT, PROJECT_ROOT } from "./project.ts";

const WRANGLER = join(APP_ROOT, "node_modules/.bin/wrangler");

/** The tables of the shop that hold a customer's rows, and the column that names the customer. */
const TABLES = {
  sessions: "user_id",
  page_views: "user_id",
  loyalty_members: "user_id",
  orders: "user_id",
} as const;

/** A table of the shop that is keyed by the customer number. */
export type ShopTable = keyof typeof TABLES;

/** Runs one statement on the app's local database and returns its rows. */
function query<T>(sql: string): T[] {
  const result = spawnSync(
    WRANGLER,
    [
      "d1",
      "execute",
      "DB",
      "--local",
      "--persist-to",
      join(RUN_DIR, "state", "app"),
      "--json",
      "--command",
      sql,
    ],
    {
      cwd: PROJECT_ROOT,
      encoding: "utf8",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" },
    },
  );
  if (result.status !== 0) throw new Error("The app's database could not be read");
  const answer = JSON.parse(result.stdout) as { results: T[] }[];
  return answer[0]?.results ?? [];
}

function customer(user: string): string {
  if (!/^[a-z0-9-]+$/.test(user)) throw new Error("Not a customer number of the tests");
  return user;
}

/** How many rows a table of the shop holds for a customer number. */
export function rowsOf(table: ShopTable, user: string): number {
  const [row] = query<{ n: number }>(
    `SELECT count(*) AS n FROM ${table} WHERE ${TABLES[table]} = '${customer(user)}'`,
  );
  if (typeof row?.n !== "number") throw new Error("The app's database gave no count");
  return row.n;
}

/**
 * Where the SDK says a customer's labelled data went (protocol §7, "Holdings"), as
 * `<declaration> <target> <reference>` lines, sorted. The SDK keeps this in the app's database.
 */
export function holdingsOf(user: string): string[] {
  return query<{ declaration: string; target_name: string; ref: string }>(
    `SELECT declaration, target_name, ref FROM consentedge_holdings WHERE subject = 'person:example/${customer(user)}'`,
  )
    .map((held) => `${held.declaration} ${held.target_name} ${held.ref}`)
    .toSorted();
}

const GATE_ROOT = join(APP_ROOT, "../../workers/gate");

/**
 * How many messages the middleware holds for core (protocol §11, "Waiting records"): the keys
 * of its `HELD` namespace, read from its local state as its operator could.
 */
export function heldAtGate(): number {
  const result = spawnSync(
    WRANGLER,
    [
      "kv",
      "key",
      "list",
      "--binding",
      "HELD",
      "--local",
      "--persist-to",
      join(RUN_DIR, "state", "gate"),
    ],
    {
      cwd: GATE_ROOT,
      encoding: "utf8",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" },
    },
  );
  if (result.status !== 0) throw new Error("The middleware's held records could not be read");
  const start = result.stdout.indexOf("[");
  return (JSON.parse(result.stdout.slice(start)) as unknown[]).length;
}
