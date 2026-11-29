/**
 * What every command needs first: the project root, the commit, the compiled declarations.
 */
import path from "node:path";
import { TierSchema, type Tier } from "@consentedge/schema";
import * as v from "valibot";
import { compileDeclarations, type CompileResult } from "../compile/compile.ts";
import { formatDiagnostic, type Diagnostic } from "../diagnostics.ts";
import { UsageError } from "../errors.ts";
import type { CliIo } from "../io.ts";
import { headCommit } from "../source/git.ts";
import { fileSystemReader } from "../source/reader.ts";

/** The project root: `--root`, resolved against the working directory. */
export function resolveRoot(io: CliIo, root: string | undefined): string {
  return path.resolve(io.cwd, root ?? ".");
}

/** Checks the value of `--commit`. */
export function parseCommit(value: string): string {
  if (!/^[0-9a-f]{7,64}$/.test(value)) {
    throw new UsageError(`--commit expects 7 to 64 lowercase hex digits, got ${value}`);
  }
  return value;
}

/**
 * The commit a manifest is stamped with by `check` and `push`: `--commit`, else `GITHUB_SHA`,
 * else the commit checked out in the project. `undefined` outside a git repository.
 */
export async function resolveCommit(
  io: CliIo,
  root: string,
  flag: string | undefined,
): Promise<string | undefined> {
  if (flag !== undefined) return parseCommit(flag);
  const fromEnv = io.env["GITHUB_SHA"];
  if (fromEnv !== undefined && /^[0-9a-f]{7,64}$/.test(fromEnv)) return fromEnv;
  return headCommit(root);
}

/** Checks the value of `--tier`. */
export function parseTier(value: string | undefined): Tier | undefined {
  if (value === undefined) return undefined;
  const parsed = v.safeParse(TierSchema, value);
  if (!parsed.success) {
    throw new UsageError(`--tier expects editorial, additive or breaking, got ${value}`);
  }
  return parsed.output;
}

/** Compiles `<root>/privacy` from the working tree. */
export function compileProject(root: string, commit: string | undefined): Promise<CompileResult> {
  return compileDeclarations({
    reader: fileSystemReader(root),
    ...(commit === undefined ? {} : { commit }),
  });
}

/** Writes diagnostics to standard error, one per line. */
export function printDiagnostics(io: CliIo, diagnostics: readonly Diagnostic[]): void {
  for (const diagnostic of diagnostics) io.stderr(`${formatDiagnostic(diagnostic)}\n`);
}

/** Writes the closing line for declarations that do not compile. */
export function printInvalid(io: CliIo, errors: readonly Diagnostic[]): void {
  io.stderr(
    `\nThe declarations are invalid: ${errors.length} error${errors.length === 1 ? "" : "s"}.\n`,
  );
}
