/**
 * "A fresh fork deploys with only environment variables set", as far as it can be shown without
 * a Cloudflare account: the deploy step of core refuses to run without a database ID, and with
 * nothing but `CONSENTEDGE_*` variables it turns the generic configuration into the deployment's
 * and Wrangler bundles and validates it (`wrangler deploy --dry-run`), without a change to any
 * file of the checkout. No real deployment is made here.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import { REPO_ROOT } from "./support/project.ts";

const CORE = join(REPO_ROOT, "workers/core");
const DATABASE_ID = "6f1c2ab9-0d3e-4c58-9a17-5b2e8d4f7c10";

/** Runs core's deploy step with exactly these variables, besides what a shell needs. */
function deploy(variables: Record<string, string>, ...args: string[]) {
  return spawnSync(process.execPath, ["scripts/deploy.mjs", ...args], {
    cwd: CORE,
    encoding: "utf8",
    env: {
      PATH: process.env["PATH"],
      HOME: process.env["HOME"],
      WRANGLER_SEND_METRICS: "false",
      CI: "true",
      ...variables,
    },
  });
}

/** What git sees as changed or new under core. Reads only. */
function changes(): string {
  const status = spawnSync("git", ["status", "--porcelain", "--", "."], {
    cwd: CORE,
    encoding: "utf8",
  });
  expect(status.status).toBe(0);
  return status.stdout;
}

beforeAll(() => {
  // The deploy command builds the dashboards first (`pnpm run deploy`); so does this test.
  if (!existsSync(join(CORE, "dist/client/user/index.html"))) {
    const built = spawnSync("pnpm", ["run", "build"], { cwd: CORE, stdio: "inherit" });
    if (built.status !== 0) throw new Error("Building core's dashboards failed");
  }
});

test("the deploy step refuses to run without a D1 database ID", () => {
  const without = deploy({});
  expect(without.status).toBe(1);
  expect(without.stderr).toContain("Not deploying: CONSENTEDGE_D1_DATABASE_ID is not set");
  // It says what to set.
  expect(without.stderr).toContain("CONSENTEDGE_VAR_<NAME>");

  // The placeholder of the generic configuration is not a database either.
  const placeholder = deploy({
    CONSENTEDGE_D1_DATABASE_ID: "00000000-0000-0000-0000-000000000000",
  });
  expect(placeholder.status).toBe(1);
  expect(placeholder.stderr).toContain("is not the ID of a D1 database");
});

test("with only CONSENTEDGE_* variables set, the deployment's configuration is complete", () => {
  const printed = deploy(
    {
      CONSENTEDGE_D1_DATABASE_ID: DATABASE_ID,
      CONSENTEDGE_ROUTES: "consent.example.org",
      CONSENTEDGE_VAR_CORE_ORIGIN: "https://consent.example.org",
    },
    "--print",
  );
  expect(printed.status).toBe(0);
  const config = JSON.parse(printed.stdout) as {
    d1_databases: { database_id: string }[];
    kv_namespaces: { id?: string }[];
    routes: unknown;
    vars: Record<string, string>;
    keep_vars: boolean;
  };
  expect(config.d1_databases[0]?.database_id).toBe(DATABASE_ID);
  // No placeholder is left: Wrangler provisions the cache namespace.
  expect(config.kv_namespaces[0]?.id).toBeUndefined();
  expect(config.routes).toEqual([{ pattern: "consent.example.org", custom_domain: true }]);
  // Only what the deployer set; everything else keeps core's defaults or the Worker's own value.
  expect(config.vars).toEqual({ CORE_ORIGIN: "https://consent.example.org" });
  expect(config.keep_vars).toBe(true);
});

test("wrangler bundles and validates that configuration without touching the checkout", () => {
  const before = changes();
  const result = deploy(
    {
      CONSENTEDGE_D1_DATABASE_ID: DATABASE_ID,
      CONSENTEDGE_ROUTES: "consent.example.org",
      CONSENTEDGE_VAR_CORE_ORIGIN: "https://consent.example.org",
    },
    "--dry-run",
  );
  const output = `${result.stdout}\n${result.stderr}`;
  expect(result.status, output).toBe(0);
  expect(output).toContain("--dry-run: exiting now.");
  // Wrangler read the deployment's configuration: its one variable, and all of core's bindings.
  expect(output).toContain('env.CORE_ORIGIN ("https://consent.example.org")');
  for (const binding of ["DB", "CACHE", "WEBHOOK_QUEUE", "ARCHIVE", "MIGRATION_LOCK", "ASSETS"]) {
    expect(output).toContain(`env.${binding}`);
  }

  // The configuration it used is written next to the generic one, ignored by git, and the
  // generated plugin module is what is checked in: the checkout is as it was.
  const written = JSON.parse(readFileSync(join(CORE, "wrangler.deploy.json"), "utf8")) as {
    d1_databases: { database_id: string }[];
  };
  expect(written.d1_databases[0]?.database_id).toBe(DATABASE_ID);
  expect(changes()).toBe(before);
  rmSync(join(CORE, "wrangler.deploy.json"), { force: true });
}, 180_000);
