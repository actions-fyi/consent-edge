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
import { placeOf, relativeFile } from "./names.ts";
import { loadProject } from "./project.ts";

export type { NodeLocation } from "./builder.ts";
export type { AnalyzerProblem } from "./interpreter.ts";
export { ProjectError } from "./project.ts";
export { BUILD_FILE_NAME, SDK_MODULE, SDK_NAMES } from "./sdk-api.ts";
export { joinPath, middlewareCovers, routePatterns } from "./entries.ts";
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

/** A queue consumer or a scheduled job: a handler no request reaches, with the inputs it reads. */
export interface BackgroundHandler {
  kind: "queue" | "scheduled";
  /** Where the handlers were given to the SDK: a file and a symbol. */
  at: string;
  /** The IDs of the input nodes it reads, sorted. */
  inputs: string[];
}

/** The result of {@link analyze}. */
export interface Analysis {
  /** The data-path graph, in canonical order. */
  graph: DataGraph;
  /** Where each node is in the source, by node ID. Not part of the graph. */
  locations: Record<string, NodeLocation>;
  /** The queue and scheduled handlers. The graph has no entry for them; their nodes are in it. */
  background: BackgroundHandler[];
  /** What the analysis could not work with. The graph is not complete while there is any. */
  problems: AnalyzerProblem[];
  /** The files that were read, relative to the root. */
  files: string[];
  /** The build modules (`consentedge.build.ts`) the project includes, relative to the root. */
  buildModules: string[];
}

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
  const found = findEntries(interpreter, project.root);
  const problems = [...interpreter.problems, ...found.problems];
  if (found.entries.length === 0 && found.background.length === 0) {
    problems.push({
      code: "no_entry",
      file: project.files[0] ? relativeFile(project.root, project.files[0]) : "",
      line: 1,
      column: 1,
      message:
        "No entry found: the project neither calls withConsentedge nor registers a route on a router",
    });
  }
  const { graph, locations, id } = interpreter.builder.finish(options.app, found.entries);
  return {
    graph,
    locations,
    background: found.background
      .map((handler) => ({
        kind: handler.kind,
        at: placeOf(project.root, handler.site),
        inputs: [...handler.inputs].map(id).toSorted(),
      }))
      .toSorted((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0)),
    problems: problems.toSorted(
      (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column,
    ),
    files: project.files.map((file) => relativeFile(project.root, file)),
    buildModules: project.buildModules,
  };
}
