import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ManifestSchema, type Hash, type Manifest } from "@consentedge/schema";
import * as v from "valibot";
import { expect, test } from "vitest";
import generated from "../fixtures/sample-app/src/consentedge.generated.ts";
import {
  compileDeclarations,
  EXIT,
  fileSystemReader,
  MANIFEST_PATH,
  renderManifestJson,
  renderModule,
} from "../src/index.ts";
import { cli, edit, SAMPLE_APP, sampleApp } from "./helpers.ts";

const MODULE = "src/consentedge.generated.ts";

async function read(root: string, file: string): Promise<string> {
  return readFile(path.join(root, file), "utf8");
}

test("the sample app's checked-in module is current", async () => {
  const result = await cli(["build", "--check"], { cwd: SAMPLE_APP });
  expect(result.stderr.replace(/^.*warning:.*\n/gm, "")).toBe("");
  expect(result.code).toBe(EXIT.ok);
});

test("the module default-exports { manifest, sections }: the contract with the SDK", async () => {
  const compiled = await compileDeclarations({ reader: fileSystemReader(SAMPLE_APP) });
  if (!compiled.ok) throw new Error("expected the sample app to compile");

  // Typed as the contract says; the assignments fail to compile otherwise.
  const manifest: Manifest = generated.manifest;
  const sections: Record<Hash, string> = generated.sections;

  expect(Object.keys(generated)).toEqual(["manifest", "sections"]);
  expect(manifest).toEqual(compiled.manifest);
  expect(JSON.stringify(manifest)).toBe(JSON.stringify(compiled.manifest));
  expect(v.is(ManifestSchema, manifest)).toBe(true);
  expect(sections).toEqual(compiled.sections);
  for (const purpose of manifest.purposes) {
    expect(sections[purpose.section?.hash as Hash]).toMatch(/^## /);
  }
});

test("build writes the manifest and the module; a second run changes nothing", async () => {
  const root = await sampleApp();
  const first = await cli(["build"], { cwd: root });
  expect(first.code).toBe(EXIT.ok);
  expect(first.stdout).toContain(`${MANIFEST_PATH}: written\n${MODULE}: written\n`);

  const compiled = await compileDeclarations({ reader: fileSystemReader(root) });
  if (!compiled.ok) throw new Error("expected the sample app to compile");
  expect(await read(root, MANIFEST_PATH)).toBe(renderManifestJson(compiled.manifest));
  expect(JSON.parse(await read(root, MANIFEST_PATH))).toEqual(compiled.manifest);
  expect(await read(root, MODULE)).toBe(renderModule(compiled.manifest, compiled.sections));
  expect(await read(root, MODULE)).toBe(await read(SAMPLE_APP, MODULE));
  // The directory of the manifest is ignored by git unless the app decides otherwise.
  expect(await read(root, "privacy/.generated/.gitignore")).toContain("\n*\n");

  const second = await cli(["build"], { cwd: root });
  expect(second.stdout).toContain(`${MANIFEST_PATH}: unchanged\n${MODULE}: unchanged\n`);
});

test("the output is the same wherever and however often it is built", async () => {
  const [a, b] = [await sampleApp(), await sampleApp()];
  await cli(["build"], { cwd: a });
  // Built from another working directory, with the environment of a CI run.
  await cli(["build", "--root", b], { cwd: a, env: { GITHUB_SHA: "a".repeat(40) } });
  expect(await read(b, MODULE)).toBe(await read(a, MODULE));
  expect(await read(b, MANIFEST_PATH)).toBe(await read(a, MANIFEST_PATH));
  expect(JSON.parse(await read(a, MANIFEST_PATH))).toMatchObject({ commit: "0000000" });
});

test("build --check fails when the module is missing or stale, and writes nothing", async () => {
  const root = await sampleApp();
  const missing = await cli(["build", "--check"], { cwd: root });
  expect(missing.code).toBe(EXIT.failed);
  expect(missing.stderr).toContain(`${MODULE} does not exist`);
  await expect(read(root, MODULE)).rejects.toThrow("ENOENT");

  await cli(["build"], { cwd: root });
  expect((await cli(["build", "--check"], { cwd: root })).code).toBe(EXIT.ok);

  // A declaration changes: both generated files are stale.
  await edit(root, "privacy/purposes/newsletter.yaml", (text) => text.replace("P2Y", "P1Y"));
  const before = await read(root, MODULE);
  const stale = await cli(["build", "--check"], { cwd: root });
  expect(stale.code).toBe(EXIT.failed);
  expect(stale.stderr).toContain(`${MODULE} is stale\n${MANIFEST_PATH} is stale\n`);
  expect(stale.stderr).toContain('Run "consentedge build" and commit the result.');
  expect(await read(root, MODULE)).toBe(before);

  await cli(["build"], { cwd: root });
  expect((await cli(["build", "--check"], { cwd: root })).code).toBe(EXIT.ok);

  // A section's text changes: stale again.
  await edit(root, "privacy/sections/account.md", (text) =>
    text.replace("Questions", "Any questions"),
  );
  expect((await cli(["build", "--check"], { cwd: root })).code).toBe(EXIT.failed);
  await cli(["build"], { cwd: root });

  // A variable's value changes the resolved text, so it is stale too.
  await edit(root, "privacy/consentedge.yaml", (text) =>
    text.replace("Example GmbH", "Example AG"),
  );
  expect((await cli(["build", "--check"], { cwd: root })).code).toBe(EXIT.failed);
  await cli(["build"], { cwd: root });

  // A hand edit of the generated file is caught as well.
  await edit(root, MODULE, (text) => text.replace("Do not edit.", "Edited."));
  expect((await cli(["build", "--check"], { cwd: root })).code).toBe(EXIT.failed);
});

test("build --check passes without manifest.json, which is not checked in by default", async () => {
  const root = await sampleApp();
  await mkdir(path.join(root, "src"));
  await writeFile(path.join(root, MODULE), await read(SAMPLE_APP, MODULE));
  expect((await cli(["build", "--check"], { cwd: root })).code).toBe(EXIT.ok);
});

test("an editorial edit that does not change the compiled result leaves the build current", async () => {
  const root = await sampleApp();
  await cli(["build"], { cwd: root });
  // Comments, list order and trailing whitespace do not reach the manifest.
  await edit(root, "privacy/purposes/newsletter.yaml", (text) =>
    text.replace("recipients: [mailer]", "# reviewed\nrecipients: [ mailer ]"),
  );
  await edit(root, "privacy/sections/account.md", (text) => `${text.replace(/\n/g, "  \r\n")}\n\n`);
  expect((await cli(["build", "--check"], { cwd: root })).code).toBe(EXIT.ok);
});

test("the module path comes from --module, else from consentedge.yaml, else the default", async () => {
  const root = await sampleApp();
  await cli(["build", "--module", "app/privacy.ts"], { cwd: root });
  expect(await read(root, "app/privacy.ts")).toContain("export default generated;");
  expect((await cli(["build", "--check", "--module", "app/privacy.ts"], { cwd: root })).code).toBe(
    EXIT.ok,
  );

  await edit(root, "privacy/consentedge.yaml", (text) =>
    text.replace("module: src/consentedge.generated.ts", "module: lib/declared.ts"),
  );
  await cli(["build"], { cwd: root });
  expect(await read(root, "lib/declared.ts")).toContain("export default generated;");

  await edit(root, "privacy/consentedge.yaml", (text) =>
    text.replace("build:\n  module: lib/declared.ts\n", ""),
  );
  await cli(["build"], { cwd: root });
  expect(await read(root, MODULE)).toContain("export default generated;");

  const outside = await cli(["build", "--module", "../elsewhere.ts"], { cwd: root });
  expect(outside.code).toBe(EXIT.usage);
});

test("--commit stamps the manifest, for builds at deploy time", async () => {
  const root = await sampleApp();
  await cli(["build", "--commit", "4f1c2ab"], { cwd: root });
  expect(JSON.parse(await read(root, MANIFEST_PATH))).toMatchObject({ commit: "4f1c2ab" });
  const imported = (await import(pathToFileURL(path.join(root, MANIFEST_PATH)).href, {
    with: { type: "json" },
  })) as { default: Manifest };
  expect(imported.default.commit).toBe("4f1c2ab");
  expect((await cli(["build", "--check", "--commit", "4f1c2ab"], { cwd: root })).code).toBe(
    EXIT.ok,
  );
  expect((await cli(["build", "--check"], { cwd: root })).code).toBe(EXIT.failed);
});

test("invalid declarations: nothing is written, exit code 3", async () => {
  const root = await sampleApp();
  await edit(root, "privacy/stores.yaml", (text) =>
    text.replace("id: d1:accounts", "id: accounts"),
  );
  const result = await cli(["build"], { cwd: root });
  expect(result.code).toBe(EXIT.invalid);
  expect(result.stderr).toContain(
    "privacy/stores.yaml:4:5: error: stores.0.id: Expected a store ID such as d1:summaries",
  );
  await expect(read(root, MODULE)).rejects.toThrow("ENOENT");
});

test("rendering: a module without sections, and text that needs escaping", () => {
  const manifest = v.parse(ManifestSchema, {
    v: 0,
    app: "example",
    commit: "0000000",
    purposes: [],
    stores: [],
    lowering: [],
  });
  expect(renderModule(manifest, {})).toContain("const sections = {} as Record<Hash, string>;");
  const hash = `sha256:${"a".repeat(64)}` as Hash;
  const text = 'He said "no" \\ `${x}`\n\nlast */';
  const module = renderModule(manifest, { [hash]: text });
  expect(module).toContain(
    [
      `  "${hash}":`,
      String.raw`    "He said \"no\" \\ ` + "`${x}`" + String.raw`\n" +`,
      String.raw`    "\n" +`,
      '    "last */",',
    ].join("\n"),
  );
});
