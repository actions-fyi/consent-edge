/**
 * Flow prototype, "ceremony": counts the lines of each plain function and of the processor that
 * replaces it, from the `// ceremony:<kind>:<name>:start|end` markers in the example Worker.
 *
 * Run with `pnpm --filter @consentedge/flow measure:ceremony`.
 */
/* oxlint-disable no-console */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const files = ["plain.ts", "processors.ts", "newsletter.ts"];
const sections = new Map();

for (const file of files) {
  let open;
  for (const line of readFileSync(join(root, "example/src", file), "utf8").split("\n")) {
    const marker = /^\/\/ ceremony:(\w+):(\w+):(start|end)$/.exec(line.trim());
    if (marker) {
      open = marker[3] === "start" ? { key: `${marker[1]}:${marker[2]}`, lines: [] } : undefined;
      if (open) sections.set(open.key, open.lines);
    } else if (open) {
      open.lines.push(line);
    }
  }
}

const count = (lines) => lines.filter((line) => line.trim() !== "").length;
const characters = (lines) => lines.join("\n").replaceAll(/\s+/g, " ").trim().length;

console.log("| Piece | Plain: lines (characters) | Flow: lines (characters) | Difference |");
console.log("|---|---|---|---|");
let plainTotal = 0;
let flowTotal = 0;
for (const name of ["compose", "deliver", "route", "consumer"]) {
  const plain = sections.get(`plain:${name}`);
  const flow = sections.get(`flow:${name}`);
  plainTotal += count(plain);
  flowTotal += count(flow);
  console.log(
    `| ${name} | ${count(plain)} (${characters(plain)}) | ${count(flow)} (${characters(flow)}) | ${count(flow) - count(plain) >= 0 ? "+" : ""}${count(flow) - count(plain)} lines |`,
  );
}
console.log(
  `| total | ${plainTotal} | ${flowTotal} | ${flowTotal - plainTotal >= 0 ? "+" : ""}${flowTotal - plainTotal} lines |`,
);
for (const name of ["compose", "deliver", "route", "consumer"]) {
  for (const kind of ["plain", "flow"]) {
    console.log(
      `\n### ${kind}: ${name}\n\n\`\`\`ts\n${sections.get(`${kind}:${name}`).join("\n")}\n\`\`\``,
    );
  }
}
