#!/usr/bin/env node
// Writes src/plugins/plugins.generated.ts from the build variable CONSENTEDGE_PLUGINS
// (architecture, "Plugins": "selected by a build variable and registered through a generated
// module"). Without the variable the module registers nothing.
//
//   node scripts/generate-plugins.mjs           writes the module
//   node scripts/generate-plugins.mjs --check   fails if the module does not match the variable
/* oxlint-disable no-console */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePluginList, PLUGINS_VARIABLE, renderPluginModule } from "@consentedge/plugin-api";

const target = resolve(fileURLToPath(import.meta.url), "../../src/plugins/plugins.generated.ts");

let source;
try {
  source = renderPluginModule(parsePluginList(process.env[PLUGINS_VARIABLE]));
} catch (error) {
  console.error(`${PLUGINS_VARIABLE}: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8") !== source) {
    console.error(`src/plugins/plugins.generated.ts does not match ${PLUGINS_VARIABLE}.`);
    process.exit(1);
  }
  console.log("Plugin module: ok");
} else {
  writeFileSync(target, source);
  console.log(
    `Wrote src/plugins/plugins.generated.ts (${parsePluginList(process.env[PLUGINS_VARIABLE]).length} plugin module(s))`,
  );
}
