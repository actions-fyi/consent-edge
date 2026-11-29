/**
 * Starts the environment the end-to-end tests run against: the stub for everything outside core,
 * and core itself under `wrangler dev` with real local bindings in a fresh directory, so every
 * run starts with an empty database.
 *
 *   node e2e/server.ts
 *
 * Playwright starts this as its web server (see playwright.config.ts). It can also be run by hand
 * to look at the dashboards; `e2e/support/api.ts` has what is needed to seed them.
 */
/* oxlint-disable no-console */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADMIN_AUDIENCE, CORE_ORIGIN, CORE_PORT, STUB_ORIGIN, STUB_PORT } from "./support/ports.ts";
import { startStub } from "./support/stub.ts";

const root = join(import.meta.dirname, "..");
const state = mkdtempSync(join(tmpdir(), "consentedge-e2e-"));

// Core's signing key for this run. A secret: it goes to wrangler in a file that is deleted with
// the run's directory, never into the repository.
const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const signingKey = JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey));
const secrets = join(state, "secrets.env");
// A JWK holds no single quote, so the value can stand in single quotes as it is.
writeFileSync(secrets, `SIGNING_KEY='${signingKey}'\n`, { mode: 0o600 });

const variables: Record<string, string> = {
  CORE_ORIGIN,
  ADMIN_JWT_ISSUER: `${STUB_ORIGIN}/idp/admin`,
  ADMIN_JWT_AUDIENCE: ADMIN_AUDIENCE,
  ADMIN_JWKS_URL: `${STUB_ORIGIN}/idp/admin/jwks`,
  CI_OIDC_ISSUER: `${STUB_ORIGIN}/idp/ci`,
  CI_OIDC_JWKS_URL: `${STUB_ORIGIN}/idp/ci/jwks`,
  CI_OIDC_AUDIENCE: CORE_ORIGIN,
};

const stub = await startStub(STUB_PORT);

const wrangler = spawn(
  "pnpm",
  [
    "exec",
    "wrangler",
    "dev",
    "--port",
    String(CORE_PORT),
    "--ip",
    "127.0.0.1",
    "--persist-to",
    join(state, "state"),
    "--env-file",
    secrets,
    "--show-interactive-dev-session=false",
    ...Object.entries(variables).flatMap(([name, value]) => ["--var", `${name}:${value}`]),
  ],
  { cwd: root, stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
);

function stop(code: number): void {
  stub.close();
  wrangler.kill("SIGTERM");
  rmSync(state, { recursive: true, force: true });
  process.exit(code);
}

wrangler.on("exit", (code) => stop(code ?? 1));
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
console.log(`Stub on ${STUB_ORIGIN}, core on ${CORE_ORIGIN}`);
