#!/usr/bin/env node
// Bundles the SQL migrations Drizzle generated in ./drizzle into src/store/migrations.generated.json,
// so that the Worker can apply them at runtime without a file system.
//
//   node scripts/bundle-migrations.mjs           writes the module
//   node scripts/bundle-migrations.mjs --check   fails if the module is out of date
/* oxlint-disable no-console */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(import.meta.url), "../..");
const folder = resolve(root, "drizzle");
const target = resolve(root, "src/store/migrations.generated.json");

const journal = JSON.parse(readFileSync(resolve(folder, "meta/_journal.json"), "utf8"));
const migrations = journal.entries
  .toSorted((a, b) => a.idx - b.idx)
  .map((entry) => {
    const sql = readFileSync(resolve(folder, `${entry.tag}.sql`), "utf8");
    return {
      tag: entry.tag,
      // The same two values Drizzle's own migrator records, so both agree on what is applied.
      when: entry.when,
      hash: createHash("sha256").update(sql).digest("hex"),
      statements: sql
        .split("--> statement-breakpoint")
        .map((statement) => statement.trim())
        .filter((statement) => statement.length > 0),
    };
  });

for (let i = 1; i < migrations.length; i++) {
  if (migrations[i].when <= migrations[i - 1].when) {
    console.error(`Migration ${migrations[i].tag} is not newer than ${migrations[i - 1].tag}.`);
    process.exit(1);
  }
}

if (process.argv.includes("--check")) {
  let current;
  try {
    current = JSON.parse(readFileSync(target, "utf8"));
  } catch {
    current = undefined;
  }
  if (JSON.stringify(current) !== JSON.stringify(migrations)) {
    console.error(
      "src/store/migrations.generated.json is out of date. Run: pnpm --filter @consentedge/core db:bundle",
    );
    process.exit(1);
  }
  console.log(`Bundled migrations: ok (${migrations.length})`);
} else {
  writeFileSync(target, `${JSON.stringify(migrations, null, 2)}\n`);
  console.log(`Wrote ${migrations.length} migration(s) to src/store/migrations.generated.json`);
}
