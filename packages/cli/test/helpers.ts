import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { onTestFinished } from "vitest";
import { run, type CheckReport, type CliIo, type ExitCode } from "../src/index.ts";

/** The fixture projects of the analyzer, which the CLI is tested on end to end. */
export const FIXTURES = fileURLToPath(new URL("../../analyzer/fixtures", import.meta.url));

/** The generated files of a project, relative to its root. */
export const GENERATED = ["consentedge.lock.json", "routes.json", "consentedge.build.ts"] as const;

/** A temporary directory, removed when the test ends. */
export async function tempDir(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "consentedge-cli-"));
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

/** Rewrites one file of a project. Fails when the change changes nothing. */
export async function edit(
  root: string,
  file: string,
  change: (text: string) => string,
): Promise<void> {
  const target = path.join(root, file);
  const before = await readFile(target, "utf8");
  const after = change(before);
  if (after === before) throw new Error(`The edit of ${file} changed nothing`);
  await writeFile(target, after);
}

/** Changes the text block of a declaration: an editorial change, which matches a difference. */
export async function touch(root: string, declaration: string): Promise<void> {
  await edit(root, "PRIVACY.md", (text) => {
    const start = text.indexOf(`id: ${declaration}\n`);
    if (start === -1) throw new Error(`No declaration ${declaration}`);
    const end = text.indexOf("<!-- /consentedge:declaration -->", start);
    return `${text.slice(0, end)}This sentence is new.\n\n${text.slice(end)}`;
  });
}

/** The line, counted from 1, of the first line of a file that contains the text. */
export async function lineOf(root: string, file: string, text: string): Promise<number> {
  const lines = (await readFile(path.join(root, file), "utf8")).split("\n");
  const index = lines.findIndex((line) => line.includes(text));
  if (index === -1) throw new Error(`${file} has no line with ${text}`);
  return index + 1;
}

/** The text of the files of a project, by path. Missing files are `undefined`. */
export async function contents(
  root: string,
  files: readonly string[],
): Promise<Record<string, string | undefined>> {
  const out: Record<string, string | undefined> = {};
  for (const file of files) {
    out[file] = await readFile(path.join(root, file), "utf8").catch(() => undefined);
  }
  return out;
}

/** What one run of the CLI produced. */
export interface RunResult {
  code: ExitCode;
  stdout: string;
  stderr: string;
}

/** Runs the CLI in process. */
export async function cli(
  args: readonly string[],
  options: { cwd: string; env?: Record<string, string | undefined> },
): Promise<RunResult> {
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    cwd: options.cwd,
    env: options.env ?? {},
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  };
  const code = await run(args, io);
  return { code, stdout, stderr };
}

/** Runs `check --json` and returns the report with the exit code. */
export async function report(root: string): Promise<CheckReport & { code: ExitCode }> {
  const result = await cli(["check", "--json"], { cwd: root });
  return { ...(JSON.parse(result.stdout) as CheckReport), code: result.code };
}
