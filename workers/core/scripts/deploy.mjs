#!/usr/bin/env node
// Deploys core from a fork without code changes (architecture, "Deployment"): applies the
// CONSENTEDGE_* build variables to the generic wrangler.jsonc, generates the plugin module, and
// runs `wrangler deploy` with the result.
//
//   node scripts/deploy.mjs             deploy
//   node scripts/deploy.mjs --dry-run   bundle and validate, upload nothing
//   node scripts/deploy.mjs --print     print the deployment's configuration and stop
//
// It refuses to run without CONSENTEDGE_D1_DATABASE_ID, because a database created automatically
// has no jurisdiction.
/* oxlint-disable no-console */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUILD_VARIABLES,
  DeployConfigError,
  deploymentConfig,
  parseJsonc,
} from "./deploy-config.mjs";

const root = resolve(fileURLToPath(import.meta.url), "../..");
const target = resolve(root, "wrangler.deploy.json");

let config;
try {
  config = deploymentConfig(
    parseJsonc(readFileSync(resolve(root, "wrangler.jsonc"), "utf8")),
    process.env,
  );
} catch (error) {
  if (!(error instanceof DeployConfigError)) throw error;
  console.error(`Not deploying: ${error.message}\n\nBuild variables:`);
  for (const [name, meaning] of Object.entries(BUILD_VARIABLES))
    console.error(`  ${name}\n      ${meaning}`);
  process.exit(1);
}

if (process.argv.includes("--print")) {
  console.log(JSON.stringify(config, null, 2));
  process.exit(0);
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run(process.execPath, ["scripts/bundle-migrations.mjs", "--check"]);
run(process.execPath, ["scripts/generate-plugins.mjs"]);
writeFileSync(target, `${JSON.stringify(config, null, 2)}\n`);
const dryRun = process.argv.includes("--dry-run") ? ["--dry-run"] : [];
run("pnpm", ["exec", "wrangler", "deploy", "--config", "wrangler.deploy.json", ...dryRun]);
