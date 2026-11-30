/**
 * The app developer's side of the tests: a working copy of the example app in the run's
 * directory. The real `consentedge` CLI runs in it as a process, and the app Worker runs from it
 * under `wrangler dev`, which loads a changed build by itself. Changing `PRIVACY.md` there and
 * running `consentedge update` is a deployment.
 */
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { RUN_DIR } from "./ports.ts";

/** The example app in the repository. */
export const APP_ROOT = resolve(import.meta.dirname, "../..");
const REPO_ROOT = resolve(APP_ROOT, "../..");

/** The working copy of the run. */
export const PROJECT_ROOT = join(RUN_DIR, "app");

/** What the working copy is made of. Generated files come along as they are checked in. */
const COPIED = [
  "PRIVACY.md",
  "consentedge.lock.json",
  "routes.json",
  "src",
  "migrations",
  "wrangler.jsonc",
  "package.json",
];

/**
 * Copies the example app to the run's directory and links its dependencies. The copy has no git
 * history, as little else as a checkout would have.
 */
export function createProject(): void {
  mkdirSync(PROJECT_ROOT, { recursive: true });
  for (const entry of COPIED) {
    cpSync(join(APP_ROOT, entry), join(PROJECT_ROOT, entry), { recursive: true });
  }
  symlinkSync(join(APP_ROOT, "node_modules"), join(PROJECT_ROOT, "node_modules"), "dir");
  // The same compiler options, by an absolute path: the copy is not inside the repository.
  writeFileSync(
    join(PROJECT_ROOT, "tsconfig.json"),
    `${JSON.stringify(
      {
        extends: join(REPO_ROOT, "tsconfig.base.json"),
        compilerOptions: { types: [join(APP_ROOT, "worker-configuration.d.ts")] },
        include: ["src"],
      },
      null,
      2,
    )}\n`,
  );
}

/** Reads a file of the working copy. */
export function read(path: string): string {
  return readFileSync(join(PROJECT_ROOT, path), "utf8");
}

/** Replaces `search` by `replacement` in a file of the working copy; fails if it is not there. */
export function edit(path: string, search: string, replacement: string): void {
  const before = read(path);
  if (!before.includes(search)) throw new Error(`${path} does not contain: ${search}`);
  writeFileSync(join(PROJECT_ROOT, path), before.replace(search, replacement));
}

/** What a run of the CLI came to. */
export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `consentedge <args>` in the working copy, as a developer or a CI job would. */
export function cli(...args: string[]): Promise<CliResult> {
  return new Promise((done, failed) => {
    const child = spawn(join(PROJECT_ROOT, "node_modules/.bin/consentedge"), args, {
      cwd: PROJECT_ROOT,
      env: { PATH: process.env["PATH"] },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.once("error", failed);
    child.once("close", (code) => done({ code, stdout, stderr }));
  });
}
