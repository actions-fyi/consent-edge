/**
 * What `check` and `update` have in common: read `PRIVACY.md`, analyze the code, validate the
 * graph, and set the difference of the graph against the difference of the declarations.
 *
 * Change detection is one mechanism (protocol §13): `diffGraph` between the lock file's graph
 * and the current one, `compareDeclarations` between the lock file's declarations and the
 * current ones, and `detectDrift` over the two. Nothing here knows a particular kind of change.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  analyze,
  BUILD_FILE_NAME,
  ProjectError,
  type Analysis,
  type AnalyzerProblem,
} from "@consentedge/analyzer";
import {
  compareDeclarations,
  detectDrift,
  diffGraph,
  LOCK_FILE_NAME,
  parseLock,
  parsePrivacyMd,
  snapshotDeclarations,
  validateGraph,
  type DataGraph,
  type DeclarationId,
  type DeclarationSnapshot,
  type DriftResult,
  type GraphDiff,
  type GraphIssue,
  type Lock,
  type Policy,
  type PolicyComparison,
} from "@consentedge/schema";
import type { Diagnostic } from "./diagnostics.ts";
import { InvalidError, UsageError } from "./errors.ts";
import { generate, type GeneratedFile } from "./generate.ts";

/** The name of the policy file, at the project root. */
export const PRIVACY_FILE_NAME = "PRIVACY.md";

/** Where to look. */
export interface InspectOptions {
  /** The project root, absolute. */
  root: string;
  /** The `tsconfig.json`, relative to the root. */
  tsconfig?: string | undefined;
  /** The build module, relative to the root. Default: the one the project has, else the root's. */
  module?: string | undefined;
}

/** A violated rule of the graph, with the place in the source where there is one. */
export interface LocatedIssue extends GraphIssue {
  file?: string;
  line?: number;
  column?: number;
  /** Why the analysis gave the node no label. */
  note?: string;
}

/** The policy could not be read: the diagnostics name the lines. */
export interface InvalidPolicy {
  ok: false;
  diagnostics: Diagnostic[];
}

/** Everything the commands need to know about the repository. */
export interface Inspection {
  ok: true;
  root: string;
  /** The text of `PRIVACY.md`. */
  privacy: string;
  policy: Policy;
  /** The line each declaration's comment opens on. */
  lines: Record<DeclarationId, number>;
  /** The snapshots of the current declarations, sorted by ID. */
  declarations: DeclarationSnapshot[];
  analysis: Analysis;
  /** What the analysis could not work with. */
  problems: AnalyzerProblem[];
  /** The violated rules of the graph (`validateGraph`). */
  validity: LocatedIssue[];
  /** The lock file; `null` when the repository has none yet. */
  lock: Lock | null;
  /** What is wrong with a lock file that cannot be read. */
  lockIssues: Diagnostic[];
  /** The structural difference between the lock file's graph and the current data paths. */
  graphDiff: GraphDiff;
  /** The difference between the lock file's declarations and the current ones. */
  comparison: PolicyComparison;
  /** The drift, and the revisions `detectDrift` says must be raised. */
  drift: DriftResult;
  /**
   * The revisions to raise: those of `drift.raise`, and those of declarations whose own change
   * is breaking while the revision stayed (`breaking_without_revision`).
   */
  raise: DeclarationId[];
  /** The path of the build module, relative to the root. */
  modulePath: string;
  /** The generated files for this state. */
  files: GeneratedFile[];
  /** The paths of the generated files that are missing or hold something else. */
  stale: string[];
}

/**
 * The data paths of a graph: the graph without the entries that read nothing. Such a route is no
 * data path. It belongs in the route map, so that the middleware knows it, and not in the lock
 * file: a difference that touches no declaration could never be matched by one.
 */
export function dataPaths(graph: DataGraph): DataGraph {
  return { ...graph, entries: graph.entries.filter((entry) => entry.inputs.length > 0) };
}

async function read(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function modulePathOf(options: InspectOptions, analysis: Analysis): string {
  if (options.module !== undefined) {
    const relative = path.relative(options.root, path.resolve(options.root, options.module));
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new UsageError("--module expects a path inside the project root");
    }
    if (path.basename(relative) !== BUILD_FILE_NAME) {
      throw new UsageError(`--module expects a file named ${BUILD_FILE_NAME}`);
    }
    return relative.split(path.sep).join("/");
  }
  const [first, ...more] = analysis.buildModules;
  if (more.length > 0) {
    throw new UsageError(
      `The project has several ${BUILD_FILE_NAME}; name one with --module: ${analysis.buildModules.join(", ")}`,
    );
  }
  return first ?? BUILD_FILE_NAME;
}

/**
 * Inspects the repository. `privacy` replaces the text of `PRIVACY.md` on disk, and `analysis`
 * the analysis of the code: `update` uses both to look again after raising revisions.
 */
export async function inspect(
  options: InspectOptions,
  given: { privacy?: string; analysis?: Analysis } = {},
): Promise<Inspection | InvalidPolicy> {
  const privacy = given.privacy ?? (await read(path.join(options.root, PRIVACY_FILE_NAME)));
  if (privacy === undefined) {
    throw new InvalidError(`No ${PRIVACY_FILE_NAME} in the project root. Run "consentedge init".`);
  }
  const parsed = parsePrivacyMd(privacy);
  if (!parsed.ok) {
    return {
      ok: false,
      diagnostics: parsed.issues.map((issue) => ({
        code: issue.code,
        file: PRIVACY_FILE_NAME,
        line: issue.line,
        message: issue.message,
      })),
    };
  }
  const policy = parsed.policy;
  const declarations = await snapshotDeclarations(policy);

  let analysis = given.analysis;
  if (!analysis) {
    try {
      analysis = analyze({
        root: options.root,
        tsconfig: options.tsconfig,
        app: policy.app,
        declarations: policy.declarations,
      });
    } catch (error) {
      if (error instanceof ProjectError) throw new InvalidError(error.message);
      throw error;
    }
  }

  const validity = validateGraph(analysis.graph, policy.declarations).map((issue): LocatedIssue =>
    Object.assign(issue, issue.node === undefined ? {} : analysis.locations[issue.node]),
  );

  const lockText = await read(path.join(options.root, LOCK_FILE_NAME));
  const lockParsed = lockText === undefined ? undefined : parseLock(lockText);
  const lock = lockParsed?.ok ? lockParsed.lock : null;
  const lockIssues: Diagnostic[] =
    lockParsed && !lockParsed.ok
      ? lockParsed.issues.map((issue) => ({
          code: "invalid_lock",
          file: LOCK_FILE_NAME,
          message: issue.path === "" ? issue.message : `${issue.path}: ${issue.message}`,
        }))
      : [];
  if (lock && lock.graph.app !== policy.app) {
    lockIssues.push({
      code: "invalid_lock",
      file: LOCK_FILE_NAME,
      message: `The lock file belongs to the app ${lock.graph.app}, the policy to ${policy.app}`,
    });
  }

  const graphDiff = diffGraph(lock?.graph ?? null, dataPaths(analysis.graph));
  const comparison = compareDeclarations(lock?.declarations ?? null, declarations);
  const drift = detectDrift(graphDiff, comparison);
  const unraised = comparison.errors.flatMap((error) =>
    error.code === "breaking_without_revision" && error.declaration !== undefined
      ? [error.declaration]
      : [],
  );
  const raise = [...new Set([...drift.raise, ...unraised])].toSorted();

  const modulePath = modulePathOf(options, analysis);
  const files = await generate({
    app: policy.app,
    privacy,
    declarations,
    graph: analysis.graph,
    locked: dataPaths(analysis.graph),
    modulePath,
  });
  const stale: string[] = [];
  for (const file of files) {
    if (!file.same(await read(path.join(options.root, file.path)))) stale.push(file.path);
  }

  return {
    ok: true,
    root: options.root,
    privacy,
    policy,
    lines: parsed.lines,
    declarations,
    analysis,
    problems: analysis.problems,
    validity,
    lock,
    lockIssues,
    graphDiff,
    comparison,
    drift,
    raise,
    modulePath,
    files,
    stale,
  };
}
