import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { parse } from "yaml";
import { compileDeclarations, EXIT, fileSystemReader } from "../src/index.ts";
import { cli, tempDir } from "./helpers.ts";

test("init scaffolds declarations that compile, a workflow and a CODEOWNERS hint", async () => {
  const root = await tempDir();
  const result = await cli(["init", "--app", "shop", "--core", "https://consent.shop.example"], {
    cwd: root,
  });
  expect(result.code).toBe(EXIT.ok);
  expect(result.stdout).toContain("created  privacy/consentedge.yaml\n");
  expect(result.stdout).toContain("created  privacy/purposes/example.yaml\n");
  expect(result.stdout).toContain("created  privacy/sections/example.md\n");
  expect(result.stdout).toContain("created  .github/workflows/consentedge.yml\n");
  expect(result.stdout).toContain("created  .github/CODEOWNERS\n");
  expect(result.stdout).toContain('add "/privacy/ @your-privacy-contact" to .github/CODEOWNERS');

  const compiled = await compileDeclarations({ reader: fileSystemReader(root) });
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors));
  expect(compiled.warnings).toEqual([]);
  expect(compiled.config).toMatchObject({ app: "shop", core: "https://consent.shop.example" });
  expect(compiled.manifest.purposes.map((purpose) => purpose.id)).toEqual(["shop/example"]);
  expect(Object.values(compiled.sections)[0]).toContain("Example Ltd uses your email address");

  // The scaffold passes its own first check and build.
  expect((await cli(["check", "--no-base"], { cwd: root })).code).toBe(EXIT.ok);
  expect((await cli(["build"], { cwd: root })).code).toBe(EXIT.ok);
  expect((await cli(["build", "--check"], { cwd: root })).code).toBe(EXIT.ok);

  // Every YAML file points editors at its JSON Schema.
  for (const [file, schema] of [
    [
      "privacy/consentedge.yaml",
      "../node_modules/@consentedge/cli/schemas/consentedge.schema.json",
    ],
    [
      "privacy/purposes/example.yaml",
      "../../node_modules/@consentedge/cli/schemas/purpose.schema.json",
    ],
    ["privacy/stores.yaml", "../node_modules/@consentedge/cli/schemas/stores.schema.json"],
    ["privacy/lowering.yaml", "../node_modules/@consentedge/cli/schemas/lowering.schema.json"],
  ] as const) {
    expect(await readFile(path.join(root, file), "utf8")).toMatch(
      new RegExp(`^# yaml-language-server: \\$schema=${schema.replaceAll(".", "\\.")}\n`),
    );
  }
});

test("the workflow checks pull requests and pushes after a merge with id-token: write", async () => {
  const root = await tempDir();
  await cli(["init"], { cwd: root });
  const workflow = parse(
    await readFile(path.join(root, ".github/workflows/consentedge.yml"), "utf8"),
  ) as {
    on: { pull_request: unknown; push: { branches: string[] } };
    permissions: Record<string, string>;
    jobs: Record<
      string,
      { if: string; permissions?: Record<string, string>; steps: { run?: string }[] }
    >;
  };
  expect(workflow.on.pull_request).toBeDefined();
  expect(workflow.on.push.branches).toEqual(["main"]);
  expect(workflow.permissions).toEqual({ contents: "read" });

  const { check, push } = workflow.jobs;
  expect(check?.if).toBe("github.event_name == 'pull_request'");
  // The check reads the published manifest from core, which wants the job's OIDC token.
  expect(check?.permissions).toEqual({ contents: "read", "id-token": "write" });
  expect(check?.steps.map((step) => step.run).filter(Boolean)).toEqual([
    "npm ci",
    "npx consentedge build --check",
    "npx consentedge check --summary",
  ]);
  expect(push?.if).toBe("github.event_name == 'push'");
  expect(push?.permissions).toEqual({ contents: "read", "id-token": "write" });
  expect(push?.steps.at(-1)?.run).toBe("npx consentedge push");
});

test("init keeps existing files unless --force is given, and never touches CODEOWNERS", async () => {
  const root = await tempDir();
  await mkdir(path.join(root, "privacy"));
  await writeFile(path.join(root, "privacy/consentedge.yaml"), "app: mine\n");
  await writeFile(path.join(root, "CODEOWNERS"), "* @team\n");

  const kept = await cli(["init", "--app", "shop"], { cwd: root });
  expect(kept.code).toBe(EXIT.ok);
  expect(kept.stdout).toContain("kept     privacy/consentedge.yaml (exists)\n");
  expect(kept.stdout).not.toContain(".github/CODEOWNERS");
  expect(kept.stdout).toContain('add "/privacy/ @your-privacy-contact" to CODEOWNERS');
  expect(kept.stdout).toContain('Set "core" in privacy/consentedge.yaml');
  expect(await readFile(path.join(root, "privacy/consentedge.yaml"), "utf8")).toBe("app: mine\n");
  expect(await readFile(path.join(root, "CODEOWNERS"), "utf8")).toBe("* @team\n");

  const forced = await cli(["init", "--app", "shop", "--force"], { cwd: root });
  expect(forced.stdout).toContain("created  privacy/consentedge.yaml\n");
  expect(await readFile(path.join(root, "privacy/consentedge.yaml"), "utf8")).toContain(
    "app: shop\n",
  );
  expect(await readFile(path.join(root, "CODEOWNERS"), "utf8")).toBe("* @team\n");

  // Once privacy/ has an owner, the hint is not repeated.
  await writeFile(path.join(root, "CODEOWNERS"), "* @team\n/privacy/ @dpo\n");
  expect((await cli(["init"], { cwd: root })).stdout).not.toContain("code owner");
});

test("the app slug defaults to the directory name", async () => {
  const parent = await tempDir();
  const root = path.join(parent, "My Shop_2");
  await mkdir(root);
  await cli(["init", "--root", root], { cwd: parent });
  expect(await readFile(path.join(root, "privacy/consentedge.yaml"), "utf8")).toContain(
    "\napp: my-shop-2\n",
  );
});

test("init rejects a slug or URL that is not one", async () => {
  const root = await tempDir();
  expect((await cli(["init", "--app", "My App"], { cwd: root })).code).toBe(EXIT.usage);
  expect((await cli(["init", "--core", "consent.example.com"], { cwd: root })).code).toBe(
    EXIT.usage,
  );
});
