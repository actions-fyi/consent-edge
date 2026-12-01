/**
 * `consentedge check`, end to end on the analyzer's fixture projects.
 */
import { readdirSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { entryKey, hashGraph, parseLock } from "@consentedge/schema";
import { expect, test } from "vitest";
import { EXIT } from "../src/index.ts";
import {
  cli,
  contents,
  edit,
  fixture,
  FIXTURES,
  GENERATED,
  lineOf,
  report,
  tempDir,
  touch,
} from "./helpers.ts";

const DIFFERENCES = readdirSync(path.join(FIXTURES, "differences")).filter(
  (name) => name !== "static-route",
);
const INVALID = readdirSync(path.join(FIXTURES, "invalid"));

test("the clean project passes, and nothing is written", async () => {
  const root = await fixture("clean");
  const before = await contents(root, [...GENERATED, "PRIVACY.md"]);
  const result = await cli(["check"], { cwd: root });
  expect(result.stderr).toBe("");
  expect(result.stdout).toMatch(
    /^consentedge check: fixture\n {2}27 nodes, 21 edges, 6 entries \(4 routes\)\n {2}graph sha256:[0-9a-f]{64}\n\nok: the data paths and the declarations agree\n$/,
  );
  expect(result.code).toBe(EXIT.ok);
  expect(await contents(root, [...GENERATED, "PRIVACY.md"])).toEqual(before);
});

test("--json prints the report", async () => {
  const result = await report(await fixture("clean"));
  expect(result).toMatchObject({
    code: EXIT.ok,
    status: "ok",
    exit: 0,
    app: "fixture",
    invalid: [],
    locked: true,
    declarations: [],
    differences: [],
    drift: [],
    raise: [],
    warnings: [],
    stale: [],
  });
  // The entries are the four routes, the queue consumer and the scheduled job.
  expect(result.graph).toMatchObject({ nodes: 27, edges: 21, entries: 6, routes: 4 });
});

test("--root names the project", async () => {
  const root = await fixture("clean");
  const result = await cli(["check", "--root", root], { cwd: path.dirname(root) });
  expect(result.code).toBe(EXIT.ok);
});

// ---------------------------------------------------------------------------------------------
// Drift: one mechanism for every kind of difference
// ---------------------------------------------------------------------------------------------

test.each(DIFFERENCES)(
  "%s: a difference of the data paths without a change of the declarations is drift",
  async (name) => {
    const root = await fixture("clean", `differences/${name}`);
    const result = await report(root);
    expect(result.code).toBe(EXIT.failed);
    expect(result.status).toBe("failed");
    expect(result.invalid).toEqual([]);
    expect(result.differences.length).toBeGreaterThan(0);
    // Every difference is drift, for every declaration it touches.
    expect(result.drift.map((entry) => `${entry.element} ${entry.change} ${entry.key}`)).toEqual(
      result.differences.flatMap((difference) =>
        difference.touches.map(
          () => `${difference.element} ${difference.change} ${difference.key}`,
        ),
      ),
    );
    expect(new Set(result.drift.map((entry) => entry.reason))).toEqual(
      new Set(["declaration_unchanged"]),
    );
    expect(result.raise).toEqual([]);
  },
);

test.each(DIFFERENCES)(
  "%s: the same difference with a change of the declarations it touches is no drift",
  async (name) => {
    const root = await fixture("clean", `differences/${name}`);
    const touched = new Set((await report(root)).drift.map((entry) => entry.declaration ?? ""));
    for (const declaration of touched) await touch(root, declaration);
    const result = await report(root);
    expect(result.drift).toEqual([]);
    expect(result.invalid).toEqual([]);
    expect(result.declarations.map((entry) => entry.declaration)).toEqual([...touched].toSorted());
    // What is left to do is to run update: files are stale, and maybe a revision is to raise.
    expect(result.code).toBe(EXIT.failed);
    expect(result.stale).toEqual([...GENERATED]);
  },
);

test("the text report names the place, the difference, the reason and what to do", async () => {
  const root = await fixture("clean", "differences/node-added");
  const result = await cli(["check"], { cwd: root });
  expect(result.code).toBe(EXIT.failed);
  expect(result.stdout).toContain("Drift: the data paths changed and the declarations did not.\n");
  expect(result.stdout).toMatch(
    /\n {2}src\/routes\.ts:\d+:\d+: node added: src\/routes\.ts#app\.post\(\/signup\):query:ref:account touches account, which did not change \[declaration_unchanged, additive\]\n/,
  );
  expect(result.stdout).toContain(
    "entry changed: POST /signup touches account, which did not change [declaration_unchanged, additive]",
  );
  expect(result.stdout).toContain("Change the declarations in PRIVACY.md");
  expect(result.stdout).toMatch(/\nfailed: the repository is not in line\n$/);
});

test("what a difference weighs follows from what it touches", async () => {
  // A removal is editorial; a difference that touches an optional declaration is breaking.
  const removed = await report(await fixture("clean", "differences/entry-removed"));
  expect(new Set(removed.drift.map((entry) => entry.tier))).toEqual(new Set(["editorial"]));
  const changed = await report(await fixture("clean", "differences/node-changed"));
  expect(Object.fromEntries(changed.drift.map((entry) => [entry.declaration, entry.tier]))).toEqual(
    { account: "additive", newsletter: "breaking" },
  );
});

test("a breaking difference whose declaration changed less lists the revision to raise", async () => {
  const root = await fixture("clean", "differences/node-changed");
  for (const declaration of ["account", "catalogue", "newsletter"]) await touch(root, declaration);
  const result = await report(root);
  expect(result.drift).toEqual([]);
  // account and catalogue are required: an editorial change is enough for them.
  expect(result.raise).toEqual([{ declaration: "newsletter", from: 1, to: 2 }]);
  expect(result.code).toBe(EXIT.failed);
  const text = await cli(["check"], { cwd: root });
  expect(text.stdout).toContain(
    'Revisions to raise (run "consentedge update"):\n  newsletter: 1 -> 2\n',
  );
});

test("a breaking change of a declaration itself also lists the revision to raise", async () => {
  const root = await fixture("clean");
  await edit(root, "PRIVACY.md", (text) => text.replace("retention: P90D", "retention: P180D"));
  const result = await report(root);
  expect(result.raise).toEqual([{ declaration: "performance-tracking", from: 1, to: 2 }]);
  expect(result.declarations).toEqual([
    {
      declaration: "performance-tracking",
      status: "changed",
      tier: "breaking",
      reasons: [{ code: "retention_lengthened", tier: "breaking" }],
    },
  ]);
});

test("a revision that went down is invalid", async () => {
  const root = await fixture("clean");
  await cli(["update"], { cwd: root });
  await edit(root, "consentedge.lock.json", (text) =>
    text.replace(/("id": "account",(?:.|\n)*?"revision": )1/, "$13"),
  );
  const result = await report(root);
  expect(result.code).toBe(EXIT.invalid);
  expect(result.invalid).toEqual([
    {
      code: "revision_decreased",
      file: "PRIVACY.md",
      line: (await lineOf(root, "PRIVACY.md", "id: account")) - 1,
      message: "Revision of account went from 3 to 1; a revision never decreases",
    },
  ]);
});

test("a revision raised without a breaking change is allowed: no warning, only stale files", async () => {
  const root = await fixture("clean");
  await edit(root, "PRIVACY.md", (text) => text.replace("revision: 1", "revision: 2"));
  const result = await report(root);
  expect(result.invalid).toEqual([]);
  expect(result.warnings).toEqual([]);
  expect(result.raise).toEqual([]);
  expect(result.drift).toEqual([]);
  expect(result.declarations).toEqual([
    {
      declaration: "account",
      status: "changed",
      tier: "breaking",
      reasons: [{ code: "revision_raised", tier: "breaking" }],
    },
  ]);
  expect(result.stale).toEqual(["consentedge.lock.json", "consentedge.build.ts"]);
  expect((await cli(["update"], { cwd: root })).code).toBe(EXIT.ok);
  expect(await report(root)).toMatchObject({ code: EXIT.ok, warnings: [], stale: [] });
});

// ---------------------------------------------------------------------------------------------
// Stale files
// ---------------------------------------------------------------------------------------------

test("without a lock file everything is new, and the check asks for update", async () => {
  const root = await fixture("clean");
  for (const file of GENERATED) await rm(path.join(root, file));
  const result = await cli(["check"], { cwd: root });
  expect(result.code).toBe(EXIT.failed);
  expect(result.stdout).toContain(
    'No lock file yet: every data path is new. Run "consentedge update".',
  );
  expect(result.stdout).toContain(
    'Stale files (run "consentedge update"):\n  consentedge.lock.json\n  routes.json\n  consentedge.build.ts\n',
  );
  expect(result.stdout).not.toContain("Drift");
});

test("a stale lock file fails the check until update has run", async () => {
  const root = await fixture("clean", "differences/edge-added");
  await touch(root, "account");
  const stale = await report(root);
  expect(stale).toMatchObject({ code: EXIT.failed, drift: [], raise: [], stale: [...GENERATED] });
  expect((await cli(["update"], { cwd: root })).code).toBe(EXIT.ok);
  expect(await report(root)).toMatchObject({
    code: EXIT.ok,
    status: "ok",
    differences: [],
    stale: [],
  });
});

test("each generated file is checked by itself", async () => {
  const root = await fixture("clean");
  await rm(path.join(root, "routes.json"));
  expect((await report(root)).stale).toEqual(["routes.json"]);
  await cli(["update"], { cwd: root });
  await edit(root, "consentedge.build.ts", (text) => text.replace('"fixture"', '"other"'));
  expect((await report(root)).stale).toEqual(["consentedge.build.ts"]);
});

test("a generated file a formatter has laid out differently is not stale", async () => {
  const root = await fixture("clean");
  // The files as update writes them, not as the repository's formatter left the fixture's.
  for (const file of GENERATED) await rm(path.join(root, file));
  await cli(["update"], { cwd: root });
  for (const file of ["consentedge.lock.json", "routes.json"]) {
    await edit(root, file, (text) => `${JSON.stringify(JSON.parse(text))}\n`);
  }
  await edit(root, "consentedge.build.ts", (text) =>
    text.replace('"v": 0,', "v: 0,").replace('"app": "fixture",', "app: 'fixture',"),
  );
  expect(await report(root)).toMatchObject({ code: EXIT.ok, stale: [] });
});

test("a route that reads nothing is in the route map and is no data path", async () => {
  const root = await fixture("clean", "differences/static-route");
  const result = await report(root);
  // The entry is a difference of the graph. It concerns no node, so it is no drift, and no
  // declaration has to change for it. The generated files are stale.
  expect(result.differences).toEqual([
    { element: "entry", change: "added", key: "GET /health", nodes: [], touches: [] },
  ]);
  expect(result).toMatchObject({ drift: [], raise: [], code: EXIT.failed });
  expect(result.stale).toEqual([...GENERATED]);
  expect((await cli(["update"], { cwd: root })).code).toBe(EXIT.ok);
  expect(await report(root)).toMatchObject({ code: EXIT.ok, differences: [], stale: [] });
  const routes = JSON.parse(await readFile(path.join(root, "routes.json"), "utf8")) as {
    routes: { path: string; declarations: string[] }[];
  };
  expect(routes.routes.find((route) => route.path === "/health")).toMatchObject({
    declarations: [],
  });
  // The lock file holds the same graph the route map names by its hash.
  const lock = parseLock(await readFile(path.join(root, "consentedge.lock.json"), "utf8"));
  if (!lock.ok) throw new Error("The lock file does not parse");
  expect(lock.lock.graph.entries.map(entryKey)).toContain("GET /health");
  expect((routes as unknown as { graph: string }).graph).toBe(await hashGraph(lock.lock.graph));
});

test("an app whose only route reads nothing writes its first lock file", async () => {
  const root = await tempDir();
  await writeFile(
    path.join(root, "tsconfig.json"),
    await readFile(path.join(FIXTURES, "clean/tsconfig.json"), "utf8"),
  );
  await writeFile(
    path.join(root, "PRIVACY.md"),
    "<!-- consentedge:policy\napp: bare\nlocale: en\n-->\n\n# Privacy policy\n\nWe process nothing.\n",
  );
  await mkdir(path.join(root, "src"));
  await writeFile(
    path.join(root, "src/index.ts"),
    'import { respond } from "@consentedge/sdk";\nimport { Hono } from "hono";\nconst app = new Hono();\napp.get("/health", () => respond({ ok: true }));\nexport default app;\n',
  );
  expect(await report(root)).toMatchObject({ drift: [], invalid: [], locked: false });
  expect((await cli(["update"], { cwd: root })).code).toBe(EXIT.ok);
  expect(await report(root)).toMatchObject({ code: EXIT.ok, status: "ok" });
});

// ---------------------------------------------------------------------------------------------
// Invalid
// ---------------------------------------------------------------------------------------------

test.each(INVALID)("%s: a validity failure is invalid, with file and line", async (name) => {
  const root = await fixture("clean", `invalid/${name}`);
  const result = await report(root);
  expect(result.code).toBe(EXIT.invalid);
  expect(result.status).toBe("invalid");
  expect(result.invalid.length).toBeGreaterThan(0);
  for (const diagnostic of result.invalid) {
    expect(diagnostic.file).toMatch(/^src\/\w+\.ts$/);
    expect(diagnostic.line).toBeGreaterThan(0);
  }
});

test("the text report shows validity failures the way compilers do", async () => {
  const root = await fixture("clean", "invalid/raw-env");
  const result = await cli(["check"], { cwd: root });
  expect(result.code).toBe(EXIT.invalid);
  expect(result.stdout).toMatch(
    /\nsrc\/routes\.ts:\d+:\d+: error: Input src\/routes\.ts#app\.get\(\/users\/:id\):raw:store:env:DB is read around the SDK\. Read around the SDK: the data has no label \[input_around_sdk\]\n/,
  );
  expect(result.stdout).toMatch(/\ninvalid: repair the errors above first\n$/);
});

test("the codes of the validity failures are those of the protocol", async () => {
  const codes = async (name: string): Promise<string[]> => [
    ...new Set(
      (await report(await fixture("clean", `invalid/${name}`))).invalid.map((entry) => entry.code),
    ),
  ];
  expect(await codes("raw-request")).toEqual(["input_around_sdk", "unlabelled"]);
  expect(await codes("bare-fetch")).toEqual(["input_around_sdk", "unlabelled"]);
  expect(await codes("unknown-label")).toEqual(["unknown_label"]);
  expect(await codes("non-literal-id")).toEqual(["unlabelled"]);
  expect(await codes("dynamic-call")).toEqual(["label_dropped", "unlabelled"]);
  expect(await codes("console-log")).toEqual(["label_dropped", "unlabelled"]);
  expect(await codes("untracked-write")).toEqual([
    "label_dropped",
    "unlabelled",
    "untracked_write",
  ]);
  expect(await codes("outside-zone")).toEqual(["outside_zone"]);
});

test("code of a zoned declaration on a route outside its zones is invalid, and says what to do", async () => {
  const root = await fixture("clean", "invalid/outside-zone");
  const result = await cli(["check"], { cwd: root });
  expect(result.code).toBe(EXIT.invalid);
  // The place is where the route first touches the declaration.
  const line = await lineOf(root, "src/routes.ts", 'app.get("/pricing"');
  expect(result.stdout).toContain(
    `\nsrc/routes.ts:${line + 1}:19: error: Entry GET /pricing can reach performance-tracking outside its zones. Its zones are /. Move the code to a route inside them, or widen the zones in PRIVACY.md [outside_zone]\n`,
  );
  // Widening the zones in the policy repairs it: the route is inside them then.
  await edit(root, "PRIVACY.md", (text) => text.replace("zones: /\n", "zones: /, /pricing\n"));
  const widened = await report(root);
  expect(widened.invalid).toEqual([]);
  expect(widened.declarations).toMatchObject([
    {
      declaration: "performance-tracking",
      status: "changed",
      tier: "breaking",
      reasons: [{ code: "zone_widened" }],
    },
  ]);
});

test("a declaration without zones is active everywhere: no route is outside", async () => {
  const root = await fixture("clean", "invalid/outside-zone");
  await edit(root, "PRIVACY.md", (text) => text.replace("zones: /\n", ""));
  expect((await report(root)).invalid).toEqual([]);
});

test("a deletion rule for a host the declaration does not list is an error of the policy", async () => {
  const root = await fixture("clean");
  await edit(root, "PRIVACY.md", (text) =>
    text.replace("host mailer.example =", "host crm.example ="),
  );
  const result = await report(root);
  expect(result.status).toBe("invalid");
  expect(result.invalid.map((entry) => [entry.code, entry.file])).toEqual([
    ["deletion_host_not_declared", "PRIVACY.md"],
  ]);
});

test("syntax errors in PRIVACY.md are reported with their lines", async () => {
  const root = await fixture("clean");
  await edit(root, "PRIVACY.md", (text) =>
    text.replace("owner: public", "owner: nobody").replace("retention: P90D", "retention: soon"),
  );
  const owner = await lineOf(root, "PRIVACY.md", "owner: nobody");
  const retention = await lineOf(root, "PRIVACY.md", "retention: soon");
  const result = await cli(["check"], { cwd: root });
  expect(result.code).toBe(EXIT.invalid);
  const lines = result.stdout.split("\n");
  expect(lines[0]).toMatch(new RegExp(`^PRIVACY\\.md:${owner}: error: .* \\[invalid_value\\]$`));
  expect(lines[1]).toMatch(
    new RegExp(`^PRIVACY\\.md:${retention}: error: .* \\[invalid_value\\]$`),
  );
  const json = await report(root);
  expect(json.invalid.map((entry) => [entry.file, entry.line, entry.code])).toEqual([
    ["PRIVACY.md", owner, "invalid_value"],
    ["PRIVACY.md", retention, "invalid_value"],
  ]);
  expect(json.app).toBeUndefined();
});

test("violated rules of the policy are reported with the line of the declaration", async () => {
  const root = await fixture("clean");
  await edit(root, "PRIVACY.md", (text) =>
    text.replace("depends-on: account, catalogue", "depends-on: missing"),
  );
  const result = await report(root);
  expect(result.code).toBe(EXIT.invalid);
  expect(result.invalid.map((entry) => [entry.file, entry.code])).toEqual([
    ["PRIVACY.md", "unknown_dependency"],
  ]);
  expect(result.invalid[0]?.line).toBeGreaterThan(
    await lineOf(root, "PRIVACY.md", "id: catalogue"),
  );
});

test("a missing PRIVACY.md is invalid", async () => {
  const root = await fixture("clean");
  await rm(path.join(root, "PRIVACY.md"));
  const result = await cli(["check"], { cwd: root });
  expect(result.code).toBe(EXIT.invalid);
  expect(result.stderr).toBe(
    'consentedge: No PRIVACY.md in the project root. Run "consentedge init".\n',
  );
});

test("a lock file that cannot be read is invalid", async () => {
  const root = await fixture("clean");
  await writeFile(path.join(root, "consentedge.lock.json"), '{ "v": 0 }\n');
  const result = await report(root);
  expect(result.code).toBe(EXIT.invalid);
  expect(result.invalid.map((entry) => [entry.file, entry.code])).toContainEqual([
    "consentedge.lock.json",
    "invalid_lock",
  ]);
});

test("a lock file of another app is invalid", async () => {
  const root = await fixture("clean");
  await edit(root, "PRIVACY.md", (text) => text.replace("app: fixture", "app: other"));
  const result = await report(root);
  expect(result.code).toBe(EXIT.invalid);
  expect(result.invalid.map((entry) => entry.message)).toContain(
    "The lock file belongs to the app fixture, the policy to other",
  );
});

test("a project without tsconfig.json is invalid", async () => {
  const root = await fixture("clean");
  await rm(path.join(root, "tsconfig.json"));
  const result = await cli(["check"], { cwd: root });
  expect(result.code).toBe(EXIT.invalid);
  expect(result.stderr).toContain("consentedge: Cannot read tsconfig.json");
});

test("--tsconfig names another configuration", async () => {
  const root = await fixture("clean");
  const config = await readFile(path.join(root, "tsconfig.json"), "utf8");
  await rm(path.join(root, "tsconfig.json"));
  await writeFile(path.join(root, "tsconfig.app.json"), config);
  expect((await cli(["check", "--tsconfig", "tsconfig.app.json"], { cwd: root })).code).toBe(
    EXIT.ok,
  );
});

test("a route the analysis cannot read is invalid", async () => {
  const root = await fixture("clean");
  await edit(root, "src/routes.ts", (text) => text.replace('app.get("/", ', 'app.get("/a/*/b", '));
  const result = await report(root);
  expect(result.code).toBe(EXIT.invalid);
  expect(result.invalid).toContainEqual(
    expect.objectContaining({ code: "unsupported_route", file: "src/routes.ts" }),
  );
});

// ---------------------------------------------------------------------------------------------
// The step summary
// ---------------------------------------------------------------------------------------------

test("--summary appends Markdown to the file GITHUB_STEP_SUMMARY names", async () => {
  const root = await fixture("clean", "differences/node-added");
  const summary = path.join(root, "summary.md");
  await writeFile(summary, "earlier\n");
  const result = await cli(["check", "--summary"], {
    cwd: root,
    env: { GITHUB_STEP_SUMMARY: summary },
  });
  expect(result.code).toBe(EXIT.failed);
  // The terminal still gets the text report.
  expect(result.stdout).toContain("Drift: the data paths changed");
  const written = await readFile(summary, "utf8");
  expect(written).toMatch(/^earlier\n## consentedge check: fixture\n\n\*\*failed: /);
  expect(written).toContain("### Drift");
  expect(written).toContain(
    "| node added: `src/routes.ts#app.post(/signup):query:ref:account` | declaration_unchanged | `account` | additive |",
  );
});

test("--summary prints the Markdown when the variable is not set", async () => {
  const root = await fixture("clean");
  const result = await cli(["check", "--summary"], { cwd: root });
  expect(result.code).toBe(EXIT.ok);
  expect(result.stdout).toMatch(/^## consentedge check: fixture\n\n\*\*ok: /);
});

test("the Markdown report has a section for everything that is wrong", async () => {
  const drifted = await fixture("clean", "differences/node-changed");
  for (const declaration of ["account", "catalogue", "newsletter"])
    await touch(drifted, declaration);
  const raise = await cli(["check", "--summary"], { cwd: drifted });
  expect(raise.stdout).toContain("### Changed declarations");
  expect(raise.stdout).toContain("### Revisions to raise\n\n- `newsletter`: 1 to 2\n");
  expect(raise.stdout).toContain("### Stale files\n\n- `consentedge.lock.json`");
  expect(raise.stdout).toContain("Run `consentedge update`");
  const invalid = await cli(["check", "--summary"], {
    cwd: await fixture("clean", "invalid/unknown-label"),
  });
  expect(invalid.stdout).toContain("### Invalid");
  expect(invalid.stdout).toContain("| `unknown_label` |");
});
