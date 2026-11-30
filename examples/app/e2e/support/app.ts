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
} as const;

/** A table of the shop that is keyed by the customer number. */
export type ShopTable = keyof typeof TABLES;

/** How many rows a table of the shop holds for a customer number. */
export function rowsOf(table: ShopTable, user: string): number {
  if (!/^[a-z0-9-]+$/.test(user)) throw new Error("Not a customer number of the tests");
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
      `SELECT count(*) AS n FROM ${table} WHERE ${TABLES[table]} = '${user}'`,
    ],
    {
      cwd: PROJECT_ROOT,
      encoding: "utf8",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" },
    },
  );
  if (result.status !== 0) throw new Error("The app's database could not be read");
  const answer = JSON.parse(result.stdout) as { results: { n: number }[] }[];
  const count = answer[0]?.results[0]?.n;
  if (typeof count !== "number") throw new Error("The app's database gave no count");
  return count;
}
