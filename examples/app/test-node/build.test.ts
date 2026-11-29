/**
 * The generated module is checked in. This fails when `privacy/` was changed without running
 * `consentedge build`, exactly as the pull request check does.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const root = resolve(import.meta.dirname, "..");

function consentedge(...args: string[]) {
  const cli = resolve(root, "node_modules/@consentedge/cli/bin/consentedge.js");
  return spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
}

test("the generated module is what `consentedge build` makes of privacy/", () => {
  const result = consentedge("build", "--check");
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("src/consentedge.generated.ts is up to date");
});

test("the declarations are valid and a first publication is additive", () => {
  const result = consentedge("check", "--no-base", "--json");
  expect(result.status).toBe(0);
  const report = JSON.parse(result.stdout) as {
    ok: boolean;
    tier: { declared: string; minimum: string };
  };
  expect(report.ok).toBe(true);
  expect(report.tier).toMatchObject({ declared: "additive", minimum: "additive" });
});
