/**
 * The app developer's side of the tests: a working copy of the example app's repository in a
 * temporary directory, the real `consentedge` CLI run in it as a process, and the app Worker
 * started from it. Changing `privacy/`, building and restarting the Worker is a deployment.
 */
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CORE_ORIGIN } from "./ports.ts";

/** The example app in the repository, and the CLI's entry point. */
export const APP_ROOT = resolve(import.meta.dirname, "../..");
export const REPO_ROOT = resolve(APP_ROOT, "../..");
const CLI = join(REPO_ROOT, "packages/cli/bin/consentedge.js");

/** What a run of the CLI came to. */
export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** A working copy of the example app. */
export interface Project {
  readonly root: string;
  /**
   * Runs `consentedge <args>` in the working copy. `job` is the environment of the CI job the
   * command runs in (see `Issuer.ciJob`); without it the command runs as on a developer's
   * machine, with no way to get a token.
   */
  cli(args: readonly string[], options?: { job?: Record<string, string> }): Promise<CliResult>;
  /** Writes a file under the working copy, creating directories. */
  write(path: string, content: string): void;
  read(path: string): string;
  /** Replaces `search` by `replacement` in a file; fails if `search` is not there. */
  edit(path: string, search: string, replacement: string): void;
}

/**
 * Copies the example app to `<dir>/shop`, points its declarations at the local core, and links
 * the dependencies. The copy has no git history, as little else as a checkout would have.
 */
export function createProject(dir: string): Project {
  const root = join(dir, "shop");
  mkdirSync(root, { recursive: true });
  for (const entry of ["privacy", "src", "wrangler.jsonc", "package.json"]) {
    cpSync(join(APP_ROOT, entry), join(root, entry), { recursive: true });
  }
  rmSync(join(root, "privacy/.generated"), { recursive: true, force: true });
  symlinkSync(join(APP_ROOT, "node_modules"), join(root, "node_modules"), "dir");

  const project: Project = {
    root,
    write(path, content) {
      const file = join(root, path);
      mkdirSync(resolve(file, ".."), { recursive: true });
      writeFileSync(file, content);
    },
    read: (path) => readFileSync(join(root, path), "utf8"),
    edit(path, search, replacement) {
      const before = project.read(path);
      if (!before.includes(search)) throw new Error(`${path} does not contain: ${search}`);
      project.write(path, before.replace(search, replacement));
    },
    cli(args, options = {}) {
      return new Promise((done, failed) => {
        const child = spawn(process.execPath, [CLI, ...args], {
          cwd: root,
          env: { PATH: process.env["PATH"], ...options.job },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
        child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
        child.once("error", failed);
        child.once("close", (code) => done({ code, stdout, stderr }));
      });
    },
  };
  project.edit(
    "privacy/consentedge.yaml",
    "core: https://consent.example.com",
    `core: ${CORE_ORIGIN}`,
  );
  return project;
}
