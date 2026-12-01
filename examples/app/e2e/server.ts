/**
 * Starts the environment the end-to-end tests run against, all of it real:
 *
 * - core (`workers/core`) with its dashboards,
 * - the middleware (`workers/gate`) as the site,
 * - the example app, from a working copy in the run's directory,
 *
 * each under `wrangler dev` with fresh keys and empty local bindings. Three things stand in for
 * what a deployment has around the Workers:
 *
 * - the admin sign-in (support/idp.ts), for Cloudflare Access;
 * - the line to core (support/switch.ts), which a test can cut;
 * - the cron triggers: `wrangler dev` fires none, so the scheduled run of each Worker is
 *   called every few seconds here.
 *
 * Two settings are shorter than a deployment's, so that a test need not wait for minutes: the
 * middleware gives a record to its dead-letter queue after one retry, and core accepts a
 * validity of seconds.
 *
 *   node e2e/server.ts
 *
 * Playwright starts this as its web server (see playwright.config.ts). It can also be run by
 * hand to look at the site; `e2e/support/core.ts` has what is needed to set core up.
 */
/* oxlint-disable no-console */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { startIdp } from "./support/idp.ts";
import {
  ADMIN_AUDIENCE,
  APP_ORIGIN,
  APP_PORT,
  CORE_INNER_ORIGIN,
  CORE_INNER_PORT,
  CORE_ORIGIN,
  CORE_PORT,
  IDP_ORIGIN,
  IDP_PORT,
  RUN_DIR,
  SITE_ORIGIN,
  SITE_PORT,
} from "./support/ports.ts";
import { APP_ROOT, createProject, PROJECT_ROOT } from "./support/project.ts";
import { startSwitch } from "./support/switch.ts";

const CORE_ROOT = resolve(APP_ROOT, "../../workers/core");
const GATE_ROOT = resolve(APP_ROOT, "../../workers/gate");
const WRANGLER = join(APP_ROOT, "node_modules/.bin/wrangler");

rmSync(RUN_DIR, { recursive: true, force: true });
mkdirSync(RUN_DIR, { recursive: true });
createProject();

/**
 * Where the visitor is, for all three Workers: `wrangler dev` reads Cloudflare's location data
 * from this file instead of asking for the machine's own. The tests need one known place.
 */
const location = join(RUN_DIR, "cf.json");
writeFileSync(
  location,
  JSON.stringify({
    country: "DE",
    isEUCountry: "1",
    continent: "EU",
    region: "Berlin",
    regionCode: "BE",
    city: "Berlin",
    timezone: "Europe/Berlin",
    colo: "TXL",
    asn: 64496,
    asOrganization: "Example",
    httpProtocol: "HTTP/1.1",
    requestPriority: "",
    tlsVersion: "",
    tlsCipher: "",
  }),
);
const environment = {
  ...process.env,
  WRANGLER_SEND_METRICS: "false",
  CLOUDFLARE_CF_FETCH_PATH: location,
};

// The keys of this run. Secrets: they go to wrangler in files that are deleted with the run's
// directory, never into the repository.
async function secretsFile(name: string): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const jwk = JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey));
  const file = join(RUN_DIR, `${name}.env`);
  // A JWK holds no single quote, so the value can stand in single quotes as it is.
  writeFileSync(file, `SIGNING_KEY='${jwk}'\n`, { mode: 0o600 });
  return file;
}

async function wrangler(
  name: string,
  cwd: string,
  port: number,
  variables: Record<string, string>,
  config?: string,
): Promise<ChildProcess> {
  return spawn(
    WRANGLER,
    [
      "dev",
      ...(config === undefined ? [] : ["--config", config]),
      "--port",
      String(port),
      "--ip",
      "127.0.0.1",
      "--inspector-port",
      String(port + 1000),
      "--persist-to",
      join(RUN_DIR, "state", name),
      "--env-file",
      await secretsFile(name),
      "--show-interactive-dev-session=false",
      ...Object.entries(variables).flatMap(([key, value]) => ["--var", `${key}:${value}`]),
    ],
    { cwd, stdio: "inherit", env: environment },
  );
}

function replace(text: string, search: string, replacement: string): string {
  if (!text.includes(search)) throw new Error(`The middleware's wrangler.jsonc has no ${search}`);
  return text.replace(search, replacement);
}

/**
 * The middleware's configuration with one number changed: a record core does not take goes to
 * the dead-letter queue after one retry, not after twenty with waits of up to a quarter of an
 * hour. From there on everything is as deployed: the middleware holds the record and its
 * scheduled run offers it to core again.
 */
function gateConfig(): string {
  let text = readFileSync(join(GATE_ROOT, "wrangler.jsonc"), "utf8");
  text = replace(
    text,
    '"main": "src/index.ts"',
    `"main": ${JSON.stringify(join(GATE_ROOT, "src/index.ts"))}`,
  );
  text = replace(text, '"max_retries": 20', '"max_retries": 1');
  const file = join(RUN_DIR, "gate.wrangler.jsonc");
  writeFileSync(file, text);
  return file;
}

// The app's own tables. The SDK and core make theirs themselves.
const migrated = spawnSync(
  WRANGLER,
  ["d1", "migrations", "apply", "DB", "--local", "--persist-to", join(RUN_DIR, "state", "app")],
  { cwd: PROJECT_ROOT, stdio: "inherit", env: { ...environment, CI: "true" } },
);
if (migrated.status !== 0) throw new Error("The app's migrations could not be applied");

const idp = await startIdp(IDP_PORT);
// Core is reached through the switch, under its public origin. It listens behind it.
const line = await startSwitch(CORE_PORT, CORE_INNER_PORT, "example");
const processes = [
  await wrangler("core", CORE_ROOT, CORE_INNER_PORT, {
    CORE_ORIGIN,
    ADMIN_JWT_ISSUER: IDP_ORIGIN,
    ADMIN_JWT_AUDIENCE: ADMIN_AUDIENCE,
    ADMIN_JWKS_URL: `${IDP_ORIGIN}/jwks`,
    // A test sets a validity of seconds to see a consent being asked for again and expiring.
    MIN_VALIDITY_SECONDS: "1",
  }),
  await wrangler("app", PROJECT_ROOT, APP_PORT, { CORE_URL: CORE_ORIGIN, SITE_ORIGIN }),
  await wrangler(
    "gate",
    GATE_ROOT,
    SITE_PORT,
    {
      APP: "example",
      CORE_URL: CORE_ORIGIN,
      ORIGIN: APP_ORIGIN,
      SITE_ORIGIN,
      // A change at core or in the app is seen within seconds, not within a minute.
      CACHE_SECONDS: "2",
    },
    gateConfig(),
  ),
];

/**
 * The cron triggers. `wrangler dev` serves the scheduled handler of a Worker on this path and
 * fires no trigger by itself. A deployment runs them every five minutes; here it is every few
 * seconds. A run that fails, or a Worker that is not up yet, is the next run's business.
 */
const CRON_PATH = "/cdn-cgi/handler/scheduled";
const CRON_EVERY_MS = 5000;
const cron = setInterval(() => {
  for (const origin of [CORE_INNER_ORIGIN, APP_ORIGIN, SITE_ORIGIN]) {
    fetch(`${origin}${CRON_PATH}`).then(
      (response) => response.body?.cancel(),
      () => undefined,
    );
  }
}, CRON_EVERY_MS);

let stopping = false;
function stop(code: number): void {
  if (stopping) return;
  stopping = true;
  clearInterval(cron);
  idp.close();
  line.close();
  for (const child of processes) child.kill("SIGTERM");
  rmSync(RUN_DIR, { recursive: true, force: true });
  process.exit(code);
}

for (const child of processes) child.on("exit", (code) => stop(code ?? 1));
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
console.log(`Site on ${SITE_ORIGIN}, app on ${APP_ORIGIN}, core on ${CORE_ORIGIN}`);
