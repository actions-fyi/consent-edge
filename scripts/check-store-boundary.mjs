#!/usr/bin/env node
// Store boundary check (architecture: "Access only inside store/, enforced by a boundary check in
// lint"). Fails if a file in workers/core/src outside workers/core/src/store/ imports Drizzle or
// touches the D1 binding. Usage: node scripts/check-store-boundary.mjs [srcDir]
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(import.meta.url), "../..");
const srcDir = resolve(process.argv[2] ?? join(root, "workers/core/src"));
const storeDir = join(srcDir, "store") + sep;

/** What may not appear outside the store layer. */
const RULES = [
  {
    name: "imports Drizzle",
    pattern:
      /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`]drizzle-(?:orm|kit)(?:\/[^"'`]*)?["'`]/,
  },
  { name: "touches the D1 binding (env.DB)", pattern: /(?:\.|\?\.)\s*DB\b|\[\s*["'`]DB["'`]\s*\]/ },
  { name: "destructures the D1 binding (DB)", pattern: /\{[^{}]*\bDB\b[^{}]*\}\s*=/ },
  {
    name: "uses a D1 type",
    pattern: /\bD1(?:Database|PreparedStatement|Result|DatabaseSession)\b/,
  },
];

function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (/\.(?:[cm]?[jt]sx?|svelte)$/.test(entry.name)) yield path;
  }
}

/** Blanks out comments so prose about the rule does not trip it. Line numbers are kept. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))
    .replace(
      /(^|[^:"'`\\])\/\/[^\n]*/g,
      (comment, lead) => lead + " ".repeat(comment.length - lead.length),
    );
}

const violations = [];
for (const file of files(srcDir)) {
  if (file.startsWith(storeDir)) continue;
  const lines = stripComments(readFileSync(file, "utf8")).split("\n");
  lines.forEach((line, index) => {
    for (const rule of RULES) {
      if (rule.pattern.test(line)) {
        violations.push(`${relative(root, file)}:${index + 1}: ${rule.name}`);
      }
    }
  });
}

if (violations.length > 0) {
  console.error("Store boundary violated. Store access belongs in workers/core/src/store/:");
  for (const violation of violations) console.error(`  ${violation}`);
  process.exit(1);
}
console.log("Store boundary: ok");
