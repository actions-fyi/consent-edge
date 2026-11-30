import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parsePrivacyMd,
  validateGraph,
  type DataGraph,
  type GraphIssue,
  type Policy,
} from "@consentedge/schema";
import { onTestFinished } from "vitest";
import { analyze, type Analysis } from "../src/index.ts";

/** The checked-in fixture projects. */
export const FIXTURES = fileURLToPath(new URL("../fixtures", import.meta.url));

/** A temporary directory, removed when the test ends. */
export async function tempDir(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "consentedge-analyzer-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/**
 * A private copy of a fixture project. Further names are overlays: directories whose files
 * replace those of the project, e.g. `differences/node-added` over `clean`.
 */
export async function fixture(name: string, ...overlays: string[]): Promise<string> {
  const root = await tempDir();
  for (const layer of [name, ...overlays]) {
    await cp(path.join(FIXTURES, layer), root, { recursive: true });
  }
  return root;
}

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: "ES2024",
    module: "ESNext",
    moduleResolution: "bundler",
    allowImportingTsExtensions: true,
    strict: true,
    noEmit: true,
  },
  include: ["src"],
});

/** A `PRIVACY.md` with the required declaration `account` and the optional `newsletter`. */
export const PRIVACY = `<!-- consentedge:policy
app: inline
locale: en
-->

# Privacy policy

<!-- consentedge:declaration
id: account
optional: false
owner: person
data: account.email = collect, store, use
-->

Your account.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: newsletter
optional: true
owner: person
category: functionality
depends-on: account
data: newsletter.day = collect, store, use
-->

The newsletter.

<!-- /consentedge:declaration -->
`;

/** A project made of the given files (paths relative to its root), with a `tsconfig.json`. */
export async function project(files: Record<string, string>): Promise<string> {
  const root = await tempDir();
  const all = { "tsconfig.json": TSCONFIG, "PRIVACY.md": PRIVACY, ...files };
  for (const [file, content] of Object.entries(all)) {
    const target = path.join(root, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}

/** The policy of a project. */
export async function policyOf(root: string): Promise<Policy> {
  const parsed = parsePrivacyMd(await readFile(path.join(root, "PRIVACY.md"), "utf8"));
  if (!parsed.ok) throw new Error(`PRIVACY.md does not parse: ${JSON.stringify(parsed.issues)}`);
  return parsed.policy;
}

/** What the tests look at: the analysis and the violated rules of its graph. */
export interface Analyzed extends Analysis {
  policy: Policy;
  issues: GraphIssue[];
}

/** Analyzes a project with the declarations of its `PRIVACY.md`, and validates the graph. */
export async function analyzed(root: string): Promise<Analyzed> {
  const policy = await policyOf(root);
  const analysis = analyze({ root, app: policy.app, declarations: policy.declarations });
  return { ...analysis, policy, issues: validateGraph(analysis.graph, policy.declarations) };
}

/** The node of a graph with the given ID. Fails the test when there is none. */
export function nodeOf(graph: DataGraph, id: string): DataGraph["nodes"][number] {
  const found = graph.nodes.find((entry) => entry.id === id);
  if (!found) {
    throw new Error(`No node ${id}. Nodes: ${graph.nodes.map((entry) => entry.id).join(", ")}`);
  }
  return found;
}

/** The edges of a graph as `from -> to` lines. */
export function edgesOf(graph: DataGraph): string[] {
  return graph.edges.map((edge) => `${edge.from} -> ${edge.to}`);
}
