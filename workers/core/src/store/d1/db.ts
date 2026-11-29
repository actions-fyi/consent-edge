/**
 * The Drizzle handle on D1 that the store modules share.
 */
import { sql, type SQL } from "drizzle-orm";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "../schema.ts";

/** Drizzle on D1 with core's schema. */
export type Db = DrizzleD1Database<typeof schema> & { $client: D1Database };

/** Opens Drizzle on a D1 binding. */
export function openDb(database: D1Database): Db {
  return drizzle(database, { schema });
}

/**
 * A list of values as one bound parameter: `IN ${jsonList(values)}`. D1 allows 100 bound
 * parameters per statement; a JSON array read with `json_each` has no such limit.
 */
export function jsonList(values: readonly (string | number)[]): SQL {
  return sql`(SELECT value FROM json_each(${JSON.stringify(values)}))`;
}

/**
 * Rows as one bound parameter: `FROM ${jsonRows(rows)}` yields one row per element, whose `value`
 * column is the element as JSON; read members with `value ->> 'name'`.
 */
export function jsonRows(rows: readonly object[]): SQL {
  return sql`json_each(${JSON.stringify(rows)})`;
}

/**
 * A D1 statement from SQL text and parameters. Drizzle cannot put raw SQL that has parameters
 * into a batch, so the bulk statements are prepared on the client directly.
 */
export function statement(db: Db, text: string, ...params: unknown[]): D1PreparedStatement {
  return db.$client.prepare(text).bind(...params);
}

/** True when a write failed on a primary key or unique index. */
export function isUniqueViolation(error: unknown): boolean {
  for (let cause = error, depth = 0; cause instanceof Error && depth < 5; depth++) {
    if (/UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(cause.message)) return true;
    cause = cause.cause;
  }
  return false;
}
