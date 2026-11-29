import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { PROTOCOL_HEADER, type TierReason } from "@consentedge/schema";
import { beforeAll, expect, test } from "vitest";
import {
  compileDeclarations,
  EXIT,
  fileSystemReader,
  type CheckReport,
  type Compiled,
} from "../src/index.ts";
import { cli, edit, git, httpServer, json, SAMPLE_APP, sampleApp, tempDir } from "./helpers.ts";

/** The sample app as published: the base every case below is compared with. */
let published: Compiled;

beforeAll(async () => {
  const compiled = await compileDeclarations({ reader: fileSystemReader(SAMPLE_APP) });
  if (!compiled.ok) throw new Error("The sample app does not compile");
  published = compiled;
});

/** A copy of the sample app with the published manifest beside it as `base.json`. */
async function project(): Promise<string> {
  const root = await sampleApp();
  await writeFile(path.join(root, "base.json"), JSON.stringify(published.manifest));
  return root;
}

async function checkJson(
  root: string,
  ...args: string[]
): Promise<{ code: number; report: CheckReport; stderr: string }> {
  const result = await cli(["check", "--base", "base.json", "--json", ...args], { cwd: root });
  return {
    code: result.code,
    report: JSON.parse(result.stdout) as CheckReport,
    stderr: result.stderr,
  };
}

type Edit = [file: string, from: string, to: string];

async function apply(root: string, edits: readonly Edit[]): Promise<void> {
  for (const [file, from, to] of edits) {
    await edit(root, `privacy/${file}`, (text) => text.replace(from, to));
  }
}

const NEW_PURPOSE = `class: personal
owner: person
instrument: legitimate_interest
optional: true
revision: 1
data:
  search.query: [collect, use]
`;

interface Row {
  name: string;
  edits: Edit[];
  /** Files to create, relative to `privacy/`. */
  create?: Record<string, string>;
  expected: Pick<TierReason, "code" | "tier"> & Partial<TierReason>;
}

/** Protocol §4, first row. */
const EDITORIAL: Row[] = [
  {
    name: "only section text changed, revision unchanged",
    edits: [["sections/newsletter.md", "product news", "news about the product"]],
    expected: { tier: "editorial", code: "section_text_changed", purpose: "example/newsletter" },
  },
];

/** Protocol §4, second row. */
const ADDITIVE: Row[] = [
  {
    name: "new purpose",
    edits: [],
    create: { "purposes/search.yaml": NEW_PURPOSE },
    expected: { tier: "additive", code: "purpose_added", purpose: "example/search" },
  },
  {
    name: "new optional feature",
    edits: [
      [
        "features.yaml",
        "features:\n",
        "features:\n  - id: news\n    purposes: [example/newsletter]\n",
      ],
    ],
    expected: { tier: "additive", code: "feature_added", feature: "news" },
  },
  {
    name: "new recipient on a purpose whose instrument is not consent",
    edits: [
      ["purposes/ai-summaries.yaml", "recipients: [anthropic]", "recipients: [anthropic, mistral]"],
    ],
    expected: {
      tier: "additive",
      code: "recipient_added",
      purpose: "example/ai-summaries",
      subject: "mistral",
    },
  },
  {
    name: "new data item on a purpose whose instrument is not consent",
    edits: [["purposes/account.yaml", "data:\n", "data:\n  account.avatar: [store]\n"]],
    expected: {
      tier: "additive",
      code: "data_item_added",
      purpose: "example/account",
      subject: "account.avatar",
    },
  },
  {
    name: "new operation on a purpose whose instrument is not consent",
    edits: [
      [
        "purposes/account.yaml",
        "contact.email: [collect, store, use]",
        "contact.email: [collect, store, use, share]",
      ],
    ],
    expected: {
      tier: "additive",
      code: "operation_added",
      purpose: "example/account",
      subject: "contact.email:share",
    },
  },
];

/** Protocol §4, third row. `revision` names the file whose revision the change must raise. */
const BREAKING: (Row & { revision: Edit })[] = [
  {
    name: "instrument changed",
    edits: [
      ["purposes/usage-stats.yaml", "instrument: legitimate_interest", "instrument: consent"],
    ],
    revision: ["purposes/usage-stats.yaml", "revision: 1", "revision: 2"],
    expected: { tier: "breaking", code: "instrument_changed", purpose: "example/usage-stats" },
  },
  {
    name: "new recipient on a consent purpose",
    edits: [["purposes/newsletter.yaml", "recipients: [mailer]", "recipients: [mailer, crm]"]],
    revision: ["purposes/newsletter.yaml", "revision: 1", "revision: 2"],
    expected: {
      tier: "breaking",
      code: "recipient_added",
      purpose: "example/newsletter",
      subject: "crm",
    },
  },
  {
    name: "new data item on a consent purpose",
    edits: [["purposes/newsletter.yaml", "data:\n", "data:\n  account.name: [use]\n"]],
    revision: ["purposes/newsletter.yaml", "revision: 1", "revision: 2"],
    expected: {
      tier: "breaking",
      code: "data_item_added",
      purpose: "example/newsletter",
      subject: "account.name",
    },
  },
  {
    name: "new operation on a consent purpose",
    edits: [
      [
        "purposes/newsletter.yaml",
        "contact.email: [use, share]",
        "contact.email: [store, use, share]",
      ],
    ],
    revision: ["purposes/newsletter.yaml", "revision: 1", "revision: 2"],
    expected: {
      tier: "breaking",
      code: "operation_added",
      purpose: "example/newsletter",
      subject: "contact.email:store",
    },
  },
  {
    name: "an optional purpose made required",
    edits: [["purposes/ai-summaries.yaml", "optional: true", "optional: false"]],
    revision: ["purposes/ai-summaries.yaml", "revision: 2", "revision: 3"],
    expected: { tier: "breaking", code: "optional_made_required", purpose: "example/ai-summaries" },
  },
  {
    name: "retention lengthened",
    edits: [["purposes/ai-summaries.yaml", "retention: P90D", "retention: P1Y"]],
    revision: ["purposes/ai-summaries.yaml", "revision: 2", "revision: 3"],
    expected: { tier: "breaking", code: "retention_lengthened", purpose: "example/ai-summaries" },
  },
];

async function prepared(row: Row): Promise<string> {
  const root = await project();
  await apply(root, row.edits);
  for (const [file, content] of Object.entries(row.create ?? {})) {
    await writeFile(path.join(root, "privacy", file), content);
  }
  return root;
}

test("no change: tier editorial, nothing to report, any declared tier passes", async () => {
  const root = await project();
  const { code, report } = await checkJson(root, "--tier", "editorial");
  expect(code).toBe(EXIT.ok);
  expect(report).toMatchObject({
    ok: true,
    app: "example",
    manifest: published.hash,
    base: { source: "file", from: "base.json", hash: published.hash },
    tier: { declared: "editorial", minimum: "editorial" },
    problems: [],
    reasons: [],
    purposes: [],
    review: { loweringProcessors: [] },
  });
});

test.for(EDITORIAL)("editorial: $name", async (row) => {
  const root = await prepared(row);
  const { code, report } = await checkJson(root, "--tier", "editorial");
  expect(code).toBe(EXIT.ok);
  expect(report.tier).toEqual({ declared: "editorial", minimum: "editorial" });
  expect(report.reasons).toEqual([row.expected]);
});

test.for(ADDITIVE)("additive: $name", async (row) => {
  const root = await prepared(row);

  const tooLow = await checkJson(root, "--tier", "editorial");
  expect(tooLow.code).toBe(EXIT.failed);
  expect(tooLow.report.tier).toEqual({ declared: "editorial", minimum: "additive" });
  expect(tooLow.report.problems.map((problem) => problem.code)).toEqual(["tier_below_minimum"]);
  expect(tooLow.report.reasons).toContainEqual(row.expected);

  const declared = await checkJson(root, "--tier", "additive");
  expect(declared.code).toBe(EXIT.ok);
  expect(declared.report).toMatchObject({ ok: true, problems: [], notes: [] });

  // The tier in consentedge.yaml (additive in the sample app) is used when no flag is given.
  expect((await checkJson(root)).report.tier.declared).toBe("additive");
});

test.for(BREAKING)("breaking: $name", async (row) => {
  const root = await prepared(row);

  // "A breaking change must raise the revision."
  const unraised = await checkJson(root, "--tier", "breaking");
  expect(unraised.code).toBe(EXIT.failed);
  expect(unraised.report.tier.minimum).toBe("breaking");
  expect(unraised.report.problems).toMatchObject([
    { code: "breaking_without_revision", purpose: row.expected.purpose },
  ]);

  await apply(root, [row.revision]);
  const declared = await checkJson(root, "--tier", "breaking");
  expect(declared.code).toBe(EXIT.ok);
  expect(declared.report).toMatchObject({ ok: true, problems: [] });
  expect(declared.report.reasons).toContainEqual(row.expected);
  expect(declared.report.reasons).toContainEqual({
    tier: "breaking",
    code: "revision_raised",
    purpose: row.expected.purpose,
  });

  for (const tier of ["editorial", "additive"]) {
    const tooLow = await checkJson(root, "--tier", tier);
    expect(tooLow.code).toBe(EXIT.failed);
    expect(tooLow.report.problems.map((problem) => problem.code)).toEqual(["tier_below_minimum"]);
  }
});

test("breaking: revision raised (and only by a breaking change)", async () => {
  const root = await project();
  await apply(root, [["purposes/newsletter.yaml", "revision: 1", "revision: 2"]]);
  const { code, report } = await checkJson(root, "--tier", "breaking");
  expect(report.tier.minimum).toBe("breaking");
  expect(report.reasons).toEqual([
    { tier: "breaking", code: "revision_raised", purpose: "example/newsletter" },
  ]);
  // The glossary: a revision is "raised only by a breaking change".
  expect(code).toBe(EXIT.failed);
  expect(report.problems).toMatchObject([{ code: "revision_raised_without_breaking_change" }]);
});

test("a new lowering processor is flagged for review and does not fail the check", async () => {
  const root = await project();
  await edit(
    root,
    "privacy/lowering.yaml",
    (text) =>
      `${text}  - processor: stats.hash-ids\n    to: pseudonymous\n    reason: Salted hash\n`,
  );
  const { code, report } = await checkJson(root, "--tier", "editorial");
  expect(code).toBe(EXIT.ok);
  expect(report.review).toEqual({ loweringProcessors: ["stats.hash-ids"] });

  const human = await cli(["check", "--base", "base.json", "--tier", "editorial"], { cwd: root });
  expect(human.stdout).toContain(
    "Review needed: new or changed lowering processor: stats.hash-ids",
  );
});

test("no declared tier fails the check and says what is needed", async () => {
  const root = await project();
  await apply(root, [
    ["consentedge.yaml", "tier: additive\n", ""],
    ["sections/account.md", "Questions", "Any questions"],
  ]);
  const { code, report } = await checkJson(root);
  expect(code).toBe(EXIT.failed);
  expect(report.tier).toEqual({ declared: null, minimum: "editorial" });
  expect(report.problems).toMatchObject([{ code: "tier_not_declared" }]);
});

test("a declared tier above the minimum passes with a note", async () => {
  const root = await project();
  const { code, report } = await checkJson(root, "--tier", "breaking");
  expect(code).toBe(EXIT.ok);
  expect(report.notes).toHaveLength(1);
  expect(report.notes[0]).toContain('"breaking" is above the minimum "editorial"');
});

test("--no-base: first publication, every purpose is new", async () => {
  const root = await project();
  const result = await cli(["check", "--no-base"], { cwd: root });
  expect(result.code).toBe(EXIT.ok);
  expect(result.stdout).toContain("base      none (first publication)");
  expect(result.stdout).toContain("additive  example/newsletter: new purpose");
  expect(result.stdout).toContain("additive  feature summaries: new feature");
  expect(result.stdout).toContain("Minimum tier:  additive\nDeclared tier: additive");
  expect(result.stdout).toContain("privacy/stores.yaml:15:19: warning:");
  expect(result.stdout).toContain("Check passed.");
});

test("human output of a failed check lists the problems", async () => {
  const root = await prepared(BREAKING[0] as Row);
  const result = await cli(["check", "--base", "base.json", "--tier", "additive"], { cwd: root });
  expect(result.code).toBe(EXIT.failed);
  expect(result.stdout).toContain("breaking  example/usage-stats: instrument changed");
  expect(result.stdout).toContain(
    'Check failed:\n  - The declared tier "additive" is below the minimum "breaking"',
  );
  expect(result.stdout).toContain("its revision must be raised above 1");
});

test("--base accepts the answer of core's current-manifest endpoint", async () => {
  const root = await project();
  await writeFile(
    path.join(root, "base.json"),
    JSON.stringify({
      manifest: published.manifest,
      hash: published.hash,
      publishedAt: "2026-11-29T00:00:00.000Z",
    }),
  );
  expect((await checkJson(root, "--tier", "editorial")).report.base.hash).toBe(published.hash);
});

test("an unusable --base is reported without a stack trace", async () => {
  const root = await project();
  const missing = await cli(["check", "--base", "nothing.json"], { cwd: root });
  expect(missing.code).toBe(EXIT.usage);
  expect(missing.stderr).toContain("Cannot read the base manifest nothing.json");

  await writeFile(path.join(root, "base.json"), JSON.stringify({ v: 0, app: "example" }));
  const invalid = await cli(["check", "--base", "base.json"], { cwd: root });
  expect(invalid.code).toBe(EXIT.unavailable);
  expect(invalid.stderr).toContain("is not a valid manifest");
});

test("a base of another app is a rule violation", async () => {
  const root = await project();
  await writeFile(
    path.join(root, "base.json"),
    JSON.stringify({ ...published.manifest, app: "other", purposes: [], stores: [], features: [] }),
  );
  const { code, report } = await checkJson(root, "--tier", "breaking");
  expect(code).toBe(EXIT.failed);
  expect(report.problems.map((problem) => problem.code)).toContain("app_mismatch");
});

test("invalid declarations: exit code 3, diagnostics with file and line on stderr", async () => {
  const root = await project();
  await apply(root, [["purposes/newsletter.yaml", "optional: true", "optional: maybe"]]);
  const result = await cli(["check", "--base", "base.json", "--json"], { cwd: root });
  expect(result.code).toBe(EXIT.invalid);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain(
    "privacy/purposes/newsletter.yaml:6:1: error: optional: Invalid type",
  );
  expect(result.stderr).toContain("The declarations are invalid: 1 error.");
});

test("wrong usage: exit code 2", async () => {
  const root = await project();
  for (const args of [
    ["check", "--tier", "major"],
    ["check", "--base", "base.json", "--no-base"],
    ["check", "--unknown"],
    ["check", "--commit", "HEAD"],
    ["check", "--no-base", "--json", "--summary"],
    ["verify"],
    [],
  ]) {
    expect((await cli(args, { cwd: root })).code, args.join(" ")).toBe(EXIT.usage);
  }
  const help = await cli(["check", "--help"], { cwd: root });
  expect(help.code).toBe(EXIT.ok);
  expect(help.stdout).toContain("Exit codes:");
});

test("--summary appends Markdown to $GITHUB_STEP_SUMMARY and keeps the normal output", async () => {
  const root = await prepared(ADDITIVE[2] as Row);
  const summary = path.join(root, "summary.md");
  await writeFile(summary, "# Earlier step\n");
  const result = await cli(["check", "--base", "base.json", "--tier", "editorial", "--summary"], {
    cwd: root,
    env: { GITHUB_STEP_SUMMARY: summary },
  });
  expect(result.code).toBe(EXIT.failed);
  expect(result.stdout).toContain("Check failed:");
  const markdown = await readFile(summary, "utf8");
  expect(markdown).toContain("# Earlier step\n## consentedge check: failed\n");
  expect(markdown).toContain("| Minimum tier | **additive** |");
  expect(markdown).toContain("| Declared tier | **editorial** |");
  expect(markdown).toContain("| additive | `example/ai-summaries` | new recipient: mistral |");
  expect(markdown).toContain('- The declared tier "editorial" is below the minimum "additive"');

  // Together with --json, standard output stays JSON.
  const both = await cli(["check", "--base", "base.json", "--json", "--summary"], {
    cwd: root,
    env: { GITHUB_STEP_SUMMARY: summary },
  });
  expect((JSON.parse(both.stdout) as CheckReport).ok).toBe(true);
});

test("--summary prints the Markdown when there is no job summary", async () => {
  const root = await project();
  await edit(root, "privacy/lowering.yaml", (text) => text.replace("to: aggregate", "to: totals"));
  const result = await cli(["check", "--base", "base.json", "--tier", "editorial", "--summary"], {
    cwd: root,
  });
  expect(result.code).toBe(EXIT.ok);
  expect(result.stdout).toMatch(/^## consentedge check: passed\n/);
  expect(result.stdout).toContain(
    "> [!WARNING]\n> Review needed: new or changed lowering processors: `stats.count-users`",
  );
  expect(result.stdout).toContain("No changes to the declarations.");
});

test("the base comes from core by default", async () => {
  const root = await project();
  const core = await httpServer((request, response) => {
    if (request.method === "GET" && request.url === "/v1/apps/example/manifests/base") {
      json(response, 200, {
        manifest: published.manifest,
        hash: published.hash,
        inForce: true,
        revisions: {},
      });
    } else {
      json(response, 404, {});
    }
  });
  await apply(root, [
    ["consentedge.yaml", "core: https://consent.example.com", `core: ${core.url}/`],
    ["sections/account.md", "Questions", "Any questions"],
  ]);

  const result = await cli(["check", "--tier", "editorial", "--json"], { cwd: root });
  expect(result.code).toBe(EXIT.ok);
  const report = JSON.parse(result.stdout) as CheckReport;
  expect(report.base).toEqual({ source: "core", from: `${core.url}/`, hash: published.hash });
  expect(report.reasons).toEqual([
    { tier: "editorial", code: "section_text_changed", purpose: "example/account" },
  ]);
  expect(core.requests).toHaveLength(1);
  expect(core.requests[0]?.headers[PROTOCOL_HEADER.toLowerCase()]).toBe("0");
  expect(core.requests[0]?.headers.authorization).toBeUndefined();

  // A token from the environment is presented; it is for deployments that protect the endpoint.
  await cli(["check", "--tier", "editorial"], {
    cwd: root,
    env: { CONSENTEDGE_TOKEN: "local.test.token" },
  });
  expect(core.requests[1]?.headers.authorization).toBe("Bearer local.test.token");
});

test("the base is what core will compare with: an approved change that is not in force yet", async () => {
  const root = await project();
  const core = await httpServer((_request, response) =>
    json(response, 200, {
      manifest: published.manifest,
      hash: published.hash,
      inForce: false,
      revisions: {},
    }),
  );
  await apply(root, [
    ["consentedge.yaml", "core: https://consent.example.com", `core: ${core.url}`],
  ]);
  const result = await cli(["check", "--tier", "editorial", "--json"], { cwd: root });
  expect(result.code).toBe(EXIT.ok);
  const report = JSON.parse(result.stdout) as CheckReport;
  expect(report.base).toEqual({
    source: "core",
    from: core.url,
    hash: published.hash,
    approved: true,
  });
  expect(report.notes).toContain(
    "The base is a change that is approved and not in force yet: core compares the next submission with it",
  );
});

test("a purpose that was published before and removed cannot come back at a revision it had", async () => {
  const root = await project();
  const purposes = published.manifest.purposes;
  const removed = purposes[0];
  if (!removed) throw new Error("the fixture declares no purpose");
  // Core's base no longer declares the purpose, but remembers the revision it once had.
  const core = await httpServer((_request, response) =>
    json(response, 200, {
      manifest: null,
      hash: null,
      inForce: true,
      revisions: { [removed.id]: removed.revision },
    }),
  );
  await apply(root, [
    ["consentedge.yaml", "core: https://consent.example.com", `core: ${core.url}`],
  ]);
  const result = await cli(["check", "--tier", "breaking", "--json"], { cwd: root });
  expect(result.code).toBe(EXIT.failed);
  const report = JSON.parse(result.stdout) as CheckReport;
  expect(report.tier.minimum).toBe("breaking");
  expect(report.reasons).toContainEqual({
    tier: "breaking",
    code: "purpose_readded",
    purpose: removed.id,
  });
  expect(report.problems).toContainEqual(
    expect.objectContaining({ code: "revision_not_above_history", purpose: removed.id }),
  );
});

test("core answers 404: nothing is published, every purpose is new", async () => {
  const root = await project();
  const core = await httpServer((_request, response) =>
    json(
      response,
      404,
      { type: "urn:consentedge:problem:not_found", title: "Not found", status: 404 },
      "application/problem+json",
    ),
  );
  await apply(root, [
    ["consentedge.yaml", "core: https://consent.example.com", `core: ${core.url}`],
  ]);
  const result = await cli(["check", "--json"], { cwd: root });
  expect(result.code).toBe(EXIT.ok);
  const report = JSON.parse(result.stdout) as CheckReport;
  expect(report.base).toEqual({ source: "none", from: core.url, hash: null });
  expect(report.tier.minimum).toBe("additive");
});

test("core refuses or is unreachable: exit code 4 with the reason", async () => {
  const root = await project();
  const core = await httpServer((_request, response) =>
    json(
      response,
      403,
      { type: "about:blank", title: "Forbidden", status: 403, detail: "The app is not configured" },
      "application/problem+json",
    ),
  );
  await apply(root, [
    ["consentedge.yaml", "core: https://consent.example.com", `core: ${core.url}`],
  ]);
  const refused = await cli(["check"], { cwd: root });
  expect(refused.code).toBe(EXIT.unavailable);
  expect(refused.stderr).toContain(
    "Core refused to give the published manifest (HTTP 403): Forbidden. The app is not configured",
  );

  await apply(root, [["consentedge.yaml", `core: ${core.url}`, "core: http://127.0.0.1:1"]]);
  const unreachable = await cli(["check"], { cwd: root });
  expect(unreachable.code).toBe(EXIT.unavailable);
  expect(unreachable.stderr).toContain(
    "Cannot reach core at http://127.0.0.1:1/v1/apps/example/manifests/base",
  );
});

test("core answers with something that is not the protocol: exit code 4", async () => {
  const root = await project();
  const core = await httpServer((_request, response) => json(response, 200, { manifest: {} }));
  await apply(root, [
    ["consentedge.yaml", "core: https://consent.example.com", `core: ${core.url}`],
  ]);
  const result = await cli(["check"], { cwd: root });
  expect(result.code).toBe(EXIT.unavailable);
  expect(result.stderr).toContain("does not follow protocol 0");
});

test("--base-ref compiles the declarations of a git ref", async () => {
  const repository = await tempDir();
  const root = path.join(repository, "apps", "web");
  await git(repository, "init", "--quiet");
  await writeFile(path.join(repository, "README.md"), "A repository without declarations.\n");
  await git(repository, "add", ".");
  await git(repository, "commit", "--quiet", "-m", "start");
  const empty = await git(repository, "rev-parse", "HEAD");

  const { cp } = await import("node:fs/promises");
  await cp(path.join(SAMPLE_APP, "privacy"), path.join(root, "privacy"), {
    recursive: true,
    filter: (source) => !source.includes(".generated"),
  });
  await git(repository, "add", ".");
  await git(repository, "commit", "--quiet", "-m", "declare");
  const declared = await git(repository, "rev-parse", "HEAD");
  await git(repository, "branch", "published");

  // Uncommitted work on top of it: a changed section and a new recipient.
  await apply(root, [
    ["sections/account.md", "Questions", "Any questions"],
    ["purposes/ai-summaries.yaml", "recipients: [anthropic]", "recipients: [anthropic, mistral]"],
  ]);

  const result = await cli(["check", "--base-ref", "published", "--json"], { cwd: root });
  expect(result.code).toBe(EXIT.ok);
  const report = JSON.parse(result.stdout) as CheckReport;
  const base = await compileDeclarations({
    reader: fileSystemReader(SAMPLE_APP),
    commit: declared,
  });
  expect(report.base).toEqual({ source: "git", from: "published", hash: base.ok ? base.hash : "" });
  expect(report.tier).toEqual({ declared: "additive", minimum: "additive" });
  expect(report.reasons.map((reason) => reason.code).toSorted()).toEqual([
    "recipient_added",
    "section_text_changed",
  ]);

  // The working tree's manifest is stamped with HEAD, or with GITHUB_SHA in CI.
  const stamped = await compileDeclarations({ reader: fileSystemReader(root), commit: declared });
  expect(report.manifest).toBe(stamped.ok ? stamped.hash : "");
  const inCi = await cli(["check", "--base-ref", "published", "--json"], {
    cwd: root,
    env: { GITHUB_SHA: "f".repeat(40) },
  });
  expect((JSON.parse(inCi.stdout) as CheckReport).manifest).not.toBe(report.manifest);

  // A ref from before the declarations existed: nothing was published.
  const first = await cli(["check", "--base-ref", empty, "--json"], { cwd: root });
  expect((JSON.parse(first.stdout) as CheckReport).base).toEqual({ source: "none", hash: null });

  const unknown = await cli(["check", "--base-ref", "no-such-branch"], { cwd: root });
  expect(unknown.code).toBe(EXIT.unavailable);
  expect(unknown.stderr).toContain("Cannot resolve git ref no-such-branch");
  expect((await cli(["check", "--base-ref=--output=x"], { cwd: root })).code).toBe(EXIT.usage);

  // Declarations at the ref that do not compile cannot serve as a base.
  await rm(path.join(root, "privacy", "lowering.yaml"));
  await git(repository, "commit", "--quiet", "-am", "break");
  const broken = await cli(["check", "--base-ref", "HEAD"], { cwd: root });
  expect(broken.code).toBe(EXIT.invalid);
  await git(repository, "checkout", "--quiet", "published", "--", ".");
  const brokenBase = await cli(["check", "--base-ref", "HEAD"], { cwd: root });
  expect(brokenBase.code).toBe(EXIT.unavailable);
  expect(brokenBase.stderr).toContain("The declarations at HEAD do not compile");
  expect(brokenBase.stderr).toContain("privacy/lowering.yaml: error: Not found.");
});
