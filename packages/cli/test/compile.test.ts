import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  hashManifest,
  hashSection,
  ManifestSchema,
  validateManifest,
  type Hash,
} from "@consentedge/schema";
import * as v from "valibot";
import { expect, test } from "vitest";
import {
  compileDeclarations,
  fileSystemReader,
  formatDiagnostic,
  memoryReader,
  PLACEHOLDER_COMMIT,
  type CompileResult,
} from "../src/index.ts";
import { SAMPLE_APP, sampleApp } from "./helpers.ts";

/** The sample app's files, by path relative to `privacy/`. */
async function sampleFiles(): Promise<Record<string, string>> {
  const directory = path.join(SAMPLE_APP, "privacy");
  const files: Record<string, string> = {};
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.parentPath.includes(".generated")) continue;
    const file = path.join(entry.parentPath, entry.name);
    files[path.relative(directory, file).split(path.sep).join("/")] = await readFile(file, "utf8");
  }
  return files;
}

async function compileWith(
  change: (files: Record<string, string>) => void,
): Promise<CompileResult> {
  const files = await sampleFiles();
  change(files);
  return compileDeclarations({ reader: memoryReader(files) });
}

function replace(files: Record<string, string>, file: string, from: string, to: string): void {
  const before = files[file];
  if (before === undefined || !before.includes(from)) throw new Error(`${file} lacks ${from}`);
  files[file] = before.replace(from, to);
}

function errorsOf(result: CompileResult): string[] {
  if (result.ok) throw new Error("expected the compilation to fail");
  return result.errors.map(formatDiagnostic);
}

test("the sample app compiles into a valid manifest", async () => {
  const result = await compileDeclarations({ reader: fileSystemReader(SAMPLE_APP) });
  if (!result.ok) throw new Error(errorsOf(result).join("\n"));

  expect(validateManifest(result.manifest).ok).toBe(true);
  expect(v.is(ManifestSchema, result.manifest)).toBe(true);
  expect(result.manifest).toMatchObject({ v: 0, app: "example", commit: PLACEHOLDER_COMMIT });
  expect(result.manifest.purposes.map((purpose) => purpose.id)).toEqual([
    "example/account",
    "example/ai-summaries",
    "example/newsletter",
    "example/usage-stats",
  ]);
  expect(result.hash).toBe(await hashManifest(result.manifest));
  expect(result.config).toMatchObject({ app: "example", locales: ["en"], regions: ["EU"] });
});

test("the purpose of protocol section 3 compiles to the manifest entry shown there", async () => {
  const result = await compileDeclarations({
    reader: fileSystemReader(SAMPLE_APP),
    commit: "4f1c2ab",
  });
  if (!result.ok) throw new Error("expected the sample app to compile");
  const purpose = result.manifest.purposes.find((entry) => entry.id === "example/ai-summaries");
  expect(result.manifest.commit).toBe("4f1c2ab");
  expect(purpose).toEqual({
    id: "example/ai-summaries",
    class: "confidential",
    owner: "organisation",
    instrument: "confidentiality_terms",
    optional: true,
    revision: 2,
    data: { "repo.commit_titles": ["use", "share"], "repo.summary": ["store"] },
    recipients: ["anthropic"],
    retention: "P90D",
    routes: ["/api/summaries/*"],
    section: { path: "sections/ai-summaries.md", hash: purpose?.section?.hash },
  });
  expect(result.manifest.stores.find((store) => store.id === "d1:summaries")).toEqual({
    id: "d1:summaries",
    subjectKey: "installation_id",
    items: { "repo.summary": ["example/ai-summaries"] },
    derivedFrom: ["github:commits"],
  });
  expect(result.manifest.lowering).toEqual([
    { processor: "stats.count-users", to: "aggregate", reason: "Count only, no identifiers" },
  ]);
});

test("sections: variables are resolved, the text is normalised, the hash covers that text", async () => {
  const result = await compileWith((files) => {
    files["sections/account.md"] = "Café {{ controller.name }}  \r\n\r\nSecond line\t\r\n\r\n";
  });
  if (!result.ok) throw new Error("expected the sample app to compile");
  const hash = result.manifest.purposes[0]?.section?.hash as Hash;
  expect(result.sections[hash]).toBe("Café Example GmbH\n\nSecond line");
  expect(hash).toBe(await hashSection("Café Example GmbH\n\nSecond line"));
  // Every referenced section is present, keyed by hash, in hash order.
  const hashes = result.manifest.purposes.map((purpose) => purpose.section?.hash);
  expect(Object.keys(result.sections)).toEqual(hashes.toSorted());
});

test("the manifest does not depend on the order things are written in", async () => {
  const base = await compileWith(() => {});
  const shuffled = await compileWith((files) => {
    replace(files, "purposes/account.yaml", "[collect, store, use]", "[use, store, collect]");
    replace(
      files,
      "purposes/usage-stats.yaml",
      "  usage.daily_count: [store, use]\n  usage.page_views: [collect, store, use]\n",
      "  usage.page_views: [collect, store, use]\n  usage.daily_count: [store, use]\n",
    );
    replace(
      files,
      "features.yaml",
      "purposes: [example/ai-summaries, example/newsletter]",
      "purposes: [example/newsletter, example/ai-summaries]",
    );
    const stores = files["stores.yaml"] as string;
    const [head, ...entries] = stores.split(/\n(?=  - id: )/);
    files["stores.yaml"] = [head, ...entries.toReversed().map((entry) => entry.trimEnd())].join(
      "\n",
    );
  });
  if (!base.ok || !shuffled.ok) throw new Error("expected both to compile");
  expect(shuffled.manifest).toEqual(base.manifest);
  expect(JSON.stringify(shuffled.manifest)).toBe(JSON.stringify(base.manifest));
  expect(shuffled.hash).toBe(base.hash);
});

test("empty routes, cookies and features are left out; recipients default to none", async () => {
  const result = await compileWith((files) => {
    replace(
      files,
      "purposes/account.yaml",
      "routes:\n  - /api/account/*\n",
      "routes: []\ncookies: []\n",
    );
    files["features.yaml"] = "features: []\n";
  });
  if (!result.ok) throw new Error("expected the sample app to compile");
  const account = result.manifest.purposes[0];
  expect(account).not.toHaveProperty("routes");
  expect(account).not.toHaveProperty("cookies");
  expect(account?.recipients).toEqual([]);
  expect(result.manifest).not.toHaveProperty("features");
});

test("features.yaml is optional", async () => {
  const result = await compileWith((files) => {
    delete files["features.yaml"];
  });
  expect(result.ok && !("features" in result.manifest)).toBe(true);
});

test("a section may carry a locale and regions; a catalogue purpose writes its id", async () => {
  const result = await compileWith((files) => {
    replace(
      files,
      "purposes/newsletter.yaml",
      "section: sections/newsletter.md",
      "section:\n  path: sections/newsletter.md\n  locale: en\n  regions: [EU]",
    );
    files["purposes/analytics.yaml"] = [
      "id: cat/acme/analytics",
      "class: personal",
      "owner: person",
      "instrument: consent",
      "optional: true",
      "revision: 1",
      "data: { usage.page_views: [share] }",
      "recipients: [acme]",
      "",
    ].join("\n");
  });
  if (!result.ok) throw new Error(errorsOf(result).join("\n"));
  expect(result.manifest.purposes.map((purpose) => purpose.id)).toContain("cat/acme/analytics");
  expect(
    result.manifest.purposes.find((purpose) => purpose.id === "example/newsletter")?.section,
  ).toMatchObject({ path: "sections/newsletter.md", locale: "en", regions: ["EU"] });
});

test("warnings: an undeclared source and a section no purpose names", async () => {
  const result = await compileWith((files) => {
    files["sections/orphan.md"] = "Nobody reads this.\n";
  });
  if (!result.ok) throw new Error("expected the sample app to compile");
  expect(result.warnings.map(formatDiagnostic)).toEqual([
    "privacy/purposes/account.yaml:3:1: warning: Purpose example/account stores data but declares no retention: nothing limits how long it is kept [stored_without_retention]",
    "privacy/sections/orphan.md: warning: No purpose names this section [unused_section]",
    "privacy/stores.yaml:15:19: warning: Source github:commits is not a declared store; permitted purposes are not checked for it [undeclared_source]",
  ]);
});

test("reads the working tree and ignores generated files", async () => {
  const root = await sampleApp();
  await writeFile(path.join(root, "privacy", "sections", "extra.md"), "Extra\n");
  const reader = fileSystemReader(root);
  expect(await reader.list()).toContain("sections/extra.md");
  expect(await reader.read("nothing.yaml")).toBeUndefined();
  expect(await fileSystemReader(path.join(root, "missing")).list()).toEqual([]);
});

test.for<[string, (files: Record<string, string>) => void, string[]]>([
  [
    "no consentedge.yaml",
    (files) => delete files["consentedge.yaml"],
    [
      'privacy/consentedge.yaml: error: Not found. Run "consentedge init" to create the privacy/ directory [missing_file]',
    ],
  ],
  [
    "no stores.yaml",
    (files) => delete files["stores.yaml"],
    [
      'privacy/stores.yaml: error: Not found. Write "stores: []" if the app stores nothing [missing_file]',
    ],
  ],
  [
    "no lowering.yaml",
    (files) => delete files["lowering.yaml"],
    [
      'privacy/lowering.yaml: error: Not found. Write "lowering: []" if the app has no lowering processors [missing_file]',
    ],
  ],
  [
    "a wrong value in a purpose",
    (files) =>
      replace(files, "purposes/newsletter.yaml", "instrument: consent", "instrument: opt-in"),
    ["privacy/purposes/newsletter.yaml:5:1: error: instrument: Invalid type"],
  ],
  [
    "a wrong value in the settings",
    (files) => replace(files, "consentedge.yaml", "tier: additive", "tier: major"),
    ["privacy/consentedge.yaml:12:1: error: tier: Invalid type"],
  ],
  [
    "a section file that does not exist",
    (files) =>
      replace(files, "purposes/newsletter.yaml", "sections/newsletter.md", "sections/news.md"),
    [
      "privacy/purposes/newsletter.yaml:14:1: error: Section file privacy/sections/news.md does not exist [missing_section]",
    ],
  ],
  [
    "a section path that leaves privacy/sections/",
    (files) =>
      replace(
        files,
        "purposes/newsletter.yaml",
        "sections/newsletter.md",
        "sections/../../secrets.md",
      ),
    [
      "privacy/purposes/newsletter.yaml:14:1: error: Sections are Markdown files under privacy/sections/: expected a path such as sections/newsletter.md, got sections/../../secrets.md [section_path]",
    ],
  ],
  [
    "a section that is not a Markdown file under sections/",
    (files) =>
      replace(files, "purposes/newsletter.yaml", "sections/newsletter.md", "consentedge.yaml"),
    [
      "privacy/purposes/newsletter.yaml:14:1: error: Sections are Markdown files under privacy/sections/",
    ],
  ],
  [
    "a template variable without a value",
    (files) =>
      replace(files, "sections/account.md", "{{controller.contact}}", "{{controller.phone}}"),
    [
      'privacy/sections/account.md:6:12: error: Template variable {{controller.phone}} has no value. Define it under "variables" in privacy/consentedge.yaml [unresolved_variable]',
    ],
  ],
  [
    "an empty section",
    (files) => (files["sections/account.md"] = " \n\n"),
    ["privacy/sections/account.md:1: error: The section is empty [empty_section]"],
  ],
  [
    "a store item that names an undeclared purpose",
    (files) =>
      replace(
        files,
        "stores.yaml",
        "contact.email: [example/account]",
        "contact.email: [example/accounts]",
      ),
    [
      "privacy/stores.yaml:8:7: error: Store d1:accounts names undeclared purpose example/accounts [unknown_purpose]",
    ],
  ],
  [
    "a derived store whose purpose is not permitted for its source",
    (files) =>
      replace(files, "stores.yaml", "derivedFrom: [d1:page_views]", "derivedFrom: [d1:accounts]"),
    [
      "privacy/stores.yaml:25:19: error: Purpose example/usage-stats of derived store kv:stats-daily is not permitted for source d1:accounts [purpose_not_permitted_for_source]",
    ],
  ],
  [
    "a store declared twice",
    (files) =>
      (files["stores.yaml"] +=
        "  - id: d1:accounts\n    items: { account.name: [example/account] }\n"),
    ["privacy/stores.yaml:26:5: error: Store d1:accounts is declared twice [duplicate_store]"],
  ],
  [
    "a feature that names an undeclared purpose",
    (files) =>
      replace(
        files,
        "features.yaml",
        "purposes: [example/ai-summaries]\n",
        "purposes: [example/ai]\n",
      ),
    [
      "privacy/features.yaml:5:5: error: Feature summaries names undeclared purpose example/ai [unknown_purpose]",
    ],
  ],
  [
    "an id that contradicts the file name",
    (files) =>
      (files["purposes/newsletter.yaml"] =
        `id: example/news\n${files["purposes/newsletter.yaml"]}`),
    ["privacy/purposes/newsletter.yaml:1:1: error: id is example/news, but a purpose of this app"],
  ],
  [
    "a file name that is not a purpose name",
    (files) => {
      files["purposes/News_Letter.yaml"] = files["purposes/newsletter.yaml"] as string;
    },
    [
      "privacy/purposes/News_Letter.yaml:3:1: error: The file name gives the purpose ID example/News_Letter",
    ],
  ],
  [
    "a purpose file with the wrong extension",
    (files) => {
      files["purposes/extra.yml"] = files["purposes/newsletter.yaml"] as string;
    },
    ["privacy/purposes/extra.yml: error: Purposes are declared in privacy/purposes/<name>.yaml"],
  ],
  [
    "a section locale the app does not publish",
    (files) =>
      replace(
        files,
        "purposes/newsletter.yaml",
        "section: sections/newsletter.md",
        "section:\n  path: sections/newsletter.md\n  locale: de\n  regions: [EU, US-CA]",
      ),
    [
      "privacy/purposes/newsletter.yaml:16:3: error: Locale de is not among the locales in privacy/consentedge.yaml (en) [unknown_locale]",
      "privacy/purposes/newsletter.yaml:17:17: error: Region US-CA is not among the regions in privacy/consentedge.yaml (EU) [unknown_region]",
    ],
  ],
])("error: %s", async ([, change, expected]) => {
  const errors = errorsOf(await compileWith(change));
  expect(errors).toHaveLength(expected.length);
  for (const [index, start] of expected.entries()) expect(errors[index]).toContain(start);
});

test("a YAML syntax error stops that file and names its line", async () => {
  const result = await compileWith((files) =>
    replace(files, "lowering.yaml", "reason: Count only", 'reason: "Count only'),
  );
  if (result.ok) throw new Error("expected the compilation to fail");
  expect(result.errors.length).toBeGreaterThan(0);
  for (const error of result.errors) {
    expect(error).toMatchObject({ code: "yaml_syntax", file: "privacy/lowering.yaml" });
    expect(error.line).toBeGreaterThanOrEqual(7);
  }
});

test("problems in several files are all reported, sorted by file and line", async () => {
  const errors = errorsOf(
    await compileWith((files) => {
      replace(files, "purposes/newsletter.yaml", "revision: 1", "revision: 0");
      replace(files, "purposes/account.yaml", "owner: person", "owner: user");
      replace(files, "purposes/account.yaml", "class: personal", "class: secret");
      replace(files, "stores.yaml", "id: d1:accounts", "id: accounts");
    }),
  );
  expect(errors.map((error) => error.split(": error")[0])).toEqual([
    "privacy/purposes/account.yaml:3:1",
    "privacy/purposes/account.yaml:4:1",
    "privacy/purposes/newsletter.yaml:7:1",
    "privacy/stores.yaml:4:5",
  ]);
});
