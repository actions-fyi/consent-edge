/**
 * Starts the environment the end-to-end tests run against: the middleware, the double of core
 * and the test origin, each under `wrangler dev`, with fresh keys and an empty cache.
 *
 *   node e2e/server.ts
 *
 * Playwright starts this as its web server (see playwright.config.ts). It can also be run by
 * hand to look at the consent page; `e2e/support/site.ts` has what is needed to set the doubles
 * up.
 */
/* oxlint-disable no-console */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  APP_ORIGIN,
  CORE_ORIGIN,
  CORE_PORT,
  GATE_PORT,
  ORIGIN_PORT,
  SITE_ORIGIN,
} from "./support/ports.ts";

const root = join(import.meta.dirname, "..");
const state = mkdtempSync(join(tmpdir(), "consentedge-gate-e2e-"));

// The keys of this run. Secrets: they go to wrangler in files that are deleted with the run's
// directory, never into the repository.
async function privateJwk(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  return JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey));
}
// A JWK holds no single quote, so the value can stand in single quotes as it is.
const gateSecrets = join(state, "gate.env");
writeFileSync(gateSecrets, `SIGNING_KEY='${await privateJwk()}'\n`, { mode: 0o600 });
const originSecrets = join(state, "origin.env");
writeFileSync(originSecrets, `APP_KEY='${await privateJwk()}'\n`, { mode: 0o600 });

function wrangler(
  name: string,
  port: number,
  options: { config?: string; secrets?: string; variables?: Record<string, string> },
): ChildProcess {
  return spawn(
    "pnpm",
    [
      "exec",
      "wrangler",
      "dev",
      ...(options.config ? ["--config", options.config] : []),
      "--port",
      String(port),
      "--ip",
      "127.0.0.1",
      "--inspector-port",
      String(port + 1000),
      "--persist-to",
      join(state, name),
      ...(options.secrets ? ["--env-file", options.secrets] : []),
      "--show-interactive-dev-session=false",
      ...Object.entries(options.variables ?? {}).flatMap(([key, value]) => [
        "--var",
        `${key}:${value}`,
      ]),
    ],
    { cwd: root, stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
  );
}

const processes = [
  wrangler("core", CORE_PORT, {
    config: "e2e/workers/core.jsonc",
    variables: { CORE_ORIGIN, SITE_ORIGIN },
  }),
  wrangler("origin", ORIGIN_PORT, { config: "e2e/workers/origin.jsonc", secrets: originSecrets }),
  wrangler("gate", GATE_PORT, {
    secrets: gateSecrets,
    variables: { APP: "example", CORE_URL: CORE_ORIGIN, ORIGIN: APP_ORIGIN },
  }),
];

let stopping = false;
function stop(code: number): void {
  if (stopping) return;
  stopping = true;
  for (const child of processes) child.kill("SIGTERM");
  rmSync(state, { recursive: true, force: true });
  process.exit(code);
}

for (const child of processes) child.on("exit", (code) => stop(code ?? 1));
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
console.log(`Site on ${SITE_ORIGIN}, core double on ${CORE_ORIGIN}, origin on ${APP_ORIGIN}`);
