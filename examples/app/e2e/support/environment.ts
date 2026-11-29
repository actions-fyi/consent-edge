/**
 * The whole system for one test file, on this machine: core and the example app as real Workers
 * in workerd (`wrangler dev`) with real local bindings in a fresh directory, the identity
 * providers, and a working copy of the app's repository to run the CLI in.
 */
/* oxlint-disable no-console */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { admin } from "./clients.ts";
import { startIssuer, type Issuer } from "./issuer.ts";
import {
  APP_ORIGIN,
  APP_PORT,
  CORE_ORIGIN,
  CORE_PORT,
  MAIN_REF,
  PRIVACY_CONTACT,
  REPOSITORY,
} from "./ports.ts";
import { createProject, REPO_ROOT, type CliResult, type Project } from "./project.ts";
import { until, worker, type WorkerProcess } from "./workers.ts";

/** Where the shop mounts the endpoints core calls (see `src/consent.ts`). */
const APP_BASE = `${APP_ORIGIN}/consentedge`;

/** The running system. */
export interface Environment {
  issuer: Issuer;
  core: WorkerProcess;
  app: WorkerProcess;
  project: Project;
  /** Builds the generated module in the working copy and restarts the app Worker from it. */
  deployApp(): Promise<CliResult>;
  /** Runs core's scheduled jobs, then the app's, and waits until the app has caught up. */
  settle(): Promise<void>;
  stop(): Promise<void>;
}

async function privateJwk(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  return JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey));
}

/** Starts everything and registers the app at core, as a deployer does once. */
export async function startEnvironment(): Promise<Environment> {
  const coreDir = join(REPO_ROOT, "workers/core");
  // Core serves its dashboards from a build directory that wrangler wants to exist.
  if (!existsSync(join(coreDir, "dist/client/user/index.html"))) {
    const built = spawnSync("pnpm", ["run", "build"], { cwd: coreDir, stdio: "inherit" });
    if (built.status !== 0) throw new Error("Building core's dashboards failed");
  }
  const dir = mkdtempSync(join(tmpdir(), "consentedge-app-e2e-"));
  const issuer = await startIssuer();
  const project = createProject(dir);

  const core = worker({
    name: "core",
    cwd: coreDir,
    port: CORE_PORT,
    persistTo: join(dir, "core-state"),
    stateDir: dir,
    variables: issuer.coreVariables,
    secrets: { SIGNING_KEY: await privateJwk() },
  });
  const app = worker({
    name: "app",
    cwd: project.root,
    port: APP_PORT,
    persistTo: join(dir, "app-state"),
    stateDir: dir,
    variables: { CORE_URL: CORE_ORIGIN, PUBLIC_URL: APP_ORIGIN },
    secrets: { APP_SIGNING_KEY: await privateJwk() },
  });

  const environment: Environment = {
    issuer,
    core,
    app,
    project,
    async deployApp() {
      const built = await project.cli(["build"]);
      if (built.code !== 0) throw new Error(`consentedge build failed:\n${built.stderr}`);
      await app.stop();
      await app.start();
      return built;
    },
    async settle() {
      await core.runScheduled();
      await app.runScheduled();
      // The app's scheduled work goes on after the trigger returns: wait until its outbox is
      // empty and it has reconciled after this call.
      const since = Date.now() - 1000;
      await until(async () => {
        const response = await fetch(`${APP_ORIGIN}/`);
        const { consentedge } = (await response.json()) as {
          consentedge: { reconciledAt: string | null; outbox: { pending: number } };
        };
        return (
          consentedge.reconciledAt !== null &&
          Date.parse(consentedge.reconciledAt) >= since &&
          consentedge.outbox.pending === 0
        );
      }, "the app to sync with core");
    },
    async stop() {
      await Promise.allSettled([app.stop(), core.stop(), issuer.close()]);
      if (process.env["E2E_KEEP_STATE"]) console.log(`State kept in ${dir}`);
      else rmSync(dir, { recursive: true, force: true });
    },
  };

  try {
    await core.start();
    await environment.deployApp();
    // Setup, as in the admin dashboard's wizard: the privacy contact, then the app with its key
    // set, its endpoints and the CI that may submit its manifests.
    const setup = await admin(issuer, "/setup", {
      method: "PUT",
      body: { privacyContact: PRIVACY_CONTACT, variables: {} },
    });
    if (setup.status !== 200) throw new Error(`Setup failed: ${JSON.stringify(setup)}`);
    const registered = await admin(issuer, "/apps/shop", {
      method: "PUT",
      body: {
        jwksUrl: `${APP_BASE}/.well-known/jwks.json`,
        baseUrl: APP_BASE,
        ciTrust: [{ repository: REPOSITORY, ref: MAIN_REF }],
      },
    });
    if (registered.status !== 201)
      throw new Error(`Registration failed: ${JSON.stringify(registered)}`);
  } catch (error) {
    console.error(`core log:\n${core.logTail()}\napp log:\n${app.logTail()}`);
    await environment.stop();
    throw error;
  }
  return environment;
}
