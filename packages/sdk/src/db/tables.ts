/**
 * Names of the SDK's tables in the app's D1 database.
 */
import { ConfigurationError } from "../errors.ts";

/** Default prefix of the SDK's tables. */
export const DEFAULT_TABLE_PREFIX = "consentedge_";

const NAMES = [
  "migrations",
  "events",
  "grants",
  "digests",
  "buckets",
  "dirty",
  "outbox",
  "meta",
  "documents",
  "deletions",
  "requests",
  "seen",
  "announced",
  "versions",
  "policies",
] as const;

/** The SDK's table names, with the configured prefix applied. */
export type Tables = Readonly<Record<(typeof NAMES)[number], string>>;

/** Builds the table names for a prefix. The prefix becomes part of SQL, so its form is checked. */
export function tableNames(prefix: string = DEFAULT_TABLE_PREFIX): Tables {
  if (!/^[a-z][a-z0-9_]{0,40}$/.test(prefix)) {
    throw new ConfigurationError("tablePrefix must be lowercase letters, digits and underscores");
  }
  return Object.fromEntries(NAMES.map((name) => [name, `${prefix}${name}`])) as Tables;
}
