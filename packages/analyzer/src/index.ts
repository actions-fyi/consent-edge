/**
 * `@consentedge/analyzer`: the static analysis of a TypeScript app that uses the SDK. It builds
 * the one data structure of all data paths, the `DataGraph` of protocol §13: inputs, steps,
 * outputs, their labels, and the entries.
 *
 * It only builds the graph. Validity is `validateGraph`, change detection is `diffGraph` and
 * `detectDrift`, all in `@consentedge/schema`; the CLI puts them together.
 */
import { transitiveDependencies, type DataGraph } from "@consentedge/schema";
import type { NodeLocation } from "./builder.ts";
import { findEntries } from "./entries.ts";
import { Interpreter, type AnalyzerProblem } from "./interpreter.ts";
import { relativeFile } from "./names.ts";
import { loadProject } from "./project.ts";

export type { NodeLocation } from "./builder.ts";
export type { AnalyzerProblem } from "./interpreter.ts";
export { ProjectError } from "./project.ts";
export { BUILD_FILE_NAME, SDK_MODULE, SDK_NAMES } from "./sdk-api.ts";
export { joinPath, middlewareCovers, patternsOverlap, routePatterns } from "./entries.ts";
export { readExportedLiteral } from "./literal.ts";

/** What {@link analyze} needs. */
export interface AnalyzeOptions {
  /** The project root. */
  root: string;
  /** The `tsconfig.json` to load, relative to the root. Default: `tsconfig.json`. */
  tsconfig?: string | undefined;
  /** The app's slug, from its `PRIVACY.md`. */
  app: string;
  /**
   * The declarations of the app's `PRIVACY.md`, for what depends on what: a read of a key-value
   * store, an object store or a queue carries the store's declaration and its dependencies.
   */
  declarations: readonly { id: string; dependsOn: readonly string[] }[];
}

/** The result of {@link analyze}. */
export interface Analysis {
  /**
   * The data-path graph, in canonical order. Its entries are the routes and the queue and
   * scheduled handlers.
   */
  graph: DataGraph;
  /** Where each node is in the source, by node ID. Not part of the graph. */
  locations: Record<string, NodeLocation>;
  /** What the analysis could not work with. The graph is not complete while there is any. */
  problems: AnalyzerProblem[];
  /** The files that were read, relative to the root. */
  files: string[];
  /** The build modules (`consentedge.build.ts`) the project includes, relative to the root. */
  buildModules: string[];
}

/** How often all entries are followed at most, until no handler writes anything new. */
const MAX_PASSES = 8;

/**
 * Analyzes the project and returns its data-path graph. Throws a `ProjectError` when the project
 * cannot be loaded. Reads files; writes nothing.
 */
export function analyze(options: AnalyzeOptions): Analysis {
  const project = loadProject(options.root, options.tsconfig);
  const interpreter = new Interpreter(project, (id) => [
    id,
    ...transitiveDependencies(
      options.declarations.map((entry) => ({ id: entry.id, dependsOn: [...entry.dependsOn] })),
      id,
    ),
  ]);
  interpreter.runModules();
  let seen = interpreter.written;
  let found = findEntries(interpreter, project.root);
  // What one handler writes into an object, another may read. While a pass over the entries
  // still wrote something new, an entry followed earlier may have missed it: follow them again.
  for (let pass = 1; pass < MAX_PASSES && seen !== interpreter.written; pass++) {
    seen = interpreter.written;
    found = findEntries(interpreter, project.root);
  }
  // Every entry was followed: what calls the SDK and was reached by none is a problem.
  interpreter.unreached();
  interpreter.outsideReach(new Set(options.declarations.map((entry) => entry.id)));
  const problems = [...interpreter.problems, ...found.problems];
  if (found.entries.length === 0) {
    problems.push({
      code: "no_entry",
      file: project.files[0] ? relativeFile(project.root, project.files[0]) : "",
      line: 1,
      column: 1,
      message:
        "No entry found: the project neither calls withConsentedge nor registers a route on a router",
    });
  }
  const { graph, locations } = interpreter.builder.finish(options.app, found.entries);
  return {
    graph,
    locations,
    problems: problems.toSorted(
      (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column,
    ),
    files: project.files.map((file) => relativeFile(project.root, file)),
    buildModules: project.buildModules,
  };
}
