import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parsePrivacyMd, policyVariables } from "@consentedge/schema";
import { expect, test } from "vitest";
import { EXIT, privacyTemplate, workflowTemplate, WORKFLOW_PATH } from "../src/index.ts";
import { cli, tempDir } from "./helpers.ts";

test("init scaffolds PRIVACY.md and the workflow", async () => {
  const root = await tempDir();
  const result = await cli(["init", "--app", "shop"], { cwd: root });
  expect(result.code).toBe(EXIT.ok);
  expect(result.stdout).toContain("created  PRIVACY.md\n");
  expect(result.stdout).toContain(`created  ${WORKFLOW_PATH}\n`);
  expect(result.stdout).toContain('Run "consentedge update"');
  expect(await readFile(path.join(root, "PRIVACY.md"), "utf8")).toBe(
    privacyTemplate("shop").content,
  );
  expect(await readFile(path.join(root, WORKFLOW_PATH), "utf8")).toBe(workflowTemplate().content);
});

test("the scaffolded PRIVACY.md is a valid policy with a commented example", () => {
  const { content } = privacyTemplate("shop");
  const parsed = parsePrivacyMd(content);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  expect(parsed.policy.app).toBe("shop");
  expect(parsed.policy.declarations.map((entry) => [entry.id, entry.optional])).toEqual([
    ["account", false],
    ["performance-tracking", true],
  ]);
  // The explanations are comment lines the format ignores, not part of the policy's text.
  expect(content).toContain("# A declaration is the unit of consent.");
  expect(JSON.stringify(parsed.policy)).not.toContain("unit of consent");
  // Variables are left for consentedge to fill.
  expect(policyVariables(parsed.policy)).toEqual(["contact.name"]);
});

test("the scaffolded PRIVACY.md shows zones and deletion lines, and they are valid once used", () => {
  const { content } = privacyTemplate("shop");
  const examples = [
    "# hosts: *.analytics.example",
    "# zones: /shop/*, /blog/*",
    '# deletion: host *.analytics.example = user "Sign in and delete your profile." https://privacy.analytics.example/delete',
    '# deletion: store queue:EXPORTS = manual "Purge the exports of this person from the archive."',
  ];
  let used = content;
  for (const line of examples) {
    expect(content).toContain(`\n${line}\n`);
    used = used.replace(`\n${line}\n`, `\n${line.slice(2)}\n`);
  }
  const parsed = parsePrivacyMd(used);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  const [account, tracking] = parsed.policy.declarations;
  expect(account?.zones).toEqual([]);
  expect(tracking?.zones).toEqual(["/blog/*", "/shop/*"]);
  expect(tracking?.deletion).toMatchObject([
    { kind: "host", pattern: "*.analytics.example", how: "user" },
    { kind: "store", pattern: "queue:EXPORTS", how: "manual" },
  ]);
});

test("the workflow runs the check and needs no token and no backend", () => {
  const { content } = workflowTemplate();
  expect(content).toContain("npx consentedge check --summary");
  expect(content).toContain("permissions:\n  contents: read\n");
  for (const gone of ["id-token", "push", "secrets.", "TOKEN", "core"]) {
    expect(content.replace("on:\n  pull_request:\n  push:", "")).not.toContain(gone);
  }
});

test("the slug comes from the directory name when --app is not given", async () => {
  const root = path.join(await tempDir(), "My Shop_2");
  await mkdir(root);
  await cli(["init"], { cwd: root });
  expect(await readFile(path.join(root, "PRIVACY.md"), "utf8")).toContain("\napp: my-shop-2\n");
});

test("--root names the project", async () => {
  const cwd = await tempDir();
  await mkdir(path.join(cwd, "app"));
  const result = await cli(["init", "--root", "app", "--app", "shop"], { cwd });
  expect(result.code).toBe(EXIT.ok);
  expect(await readFile(path.join(cwd, "app/PRIVACY.md"), "utf8")).toContain("app: shop");
});

test("existing files are kept unless --force is given", async () => {
  const root = await tempDir();
  await writeFile(path.join(root, "PRIVACY.md"), "mine\n");
  const kept = await cli(["init", "--app", "shop"], { cwd: root });
  expect(kept.stdout).toContain("kept     PRIVACY.md (exists)\n");
  expect(await readFile(path.join(root, "PRIVACY.md"), "utf8")).toBe("mine\n");
  const forced = await cli(["init", "--app", "shop", "--force"], { cwd: root });
  expect(forced.stdout).toContain("created  PRIVACY.md\n");
  expect(await readFile(path.join(root, "PRIVACY.md"), "utf8")).toContain("app: shop");
});

test("an app slug that is none is wrong usage", async () => {
  const root = await tempDir();
  const result = await cli(["init", "--app", "My Shop"], { cwd: root });
  expect(result.code).toBe(EXIT.usage);
  expect(result.stderr).toContain("--app expects a slug");
  await expect(readFile(path.join(root, "PRIVACY.md"))).rejects.toThrow("ENOENT");
});
