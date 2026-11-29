/**
 * The few things the CLI asks of git: the current commit, and the `privacy/` directory of another
 * ref. Git is run without a shell.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { UnavailableError, UsageError } from "../errors.ts";
import { PRIVACY_DIR, type SourceReader } from "./reader.ts";

const run = promisify(execFile);

async function git(root: string, args: readonly string[]): Promise<string> {
  const { stdout } = await run("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout;
}

/** The commit checked out in `root`, or `undefined` when `root` is not in a git repository. */
export async function headCommit(root: string): Promise<string | undefined> {
  try {
    return (await git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])).trim();
  } catch {
    return undefined;
  }
}

/** A ref's `privacy/` directory, readable like the working tree's. */
export interface GitSource {
  /** The commit the ref points to. */
  commit: string;
  reader: SourceReader;
}

/**
 * Opens the `privacy/` directory of a git ref (branch, tag or commit), located where it is in the
 * working tree. Throws a `UsageError` for a ref that looks like an option and an
 * `UnavailableError` when git cannot resolve it.
 */
export async function gitRefSource(root: string, ref: string): Promise<GitSource> {
  if (ref === "" || ref.startsWith("-")) throw new UsageError(`Not a git ref: ${ref}`);
  let commit: string;
  let prefix: string;
  try {
    commit = (await git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).trim();
    prefix = (await git(root, ["rev-parse", "--show-prefix"])).trim();
  } catch {
    throw new UnavailableError(
      `Cannot resolve git ref ${ref}. In CI, fetch it first (actions/checkout with fetch-depth: 0).`,
    );
  }
  const directory = `${prefix}${PRIVACY_DIR}/`;
  let files: string[] | undefined;
  return {
    commit,
    reader: {
      async list() {
        files ??= (
          await git(root, [
            "ls-tree",
            "-r",
            "-z",
            "--name-only",
            "--full-tree",
            commit,
            "--",
            directory,
          ])
        )
          .split("\0")
          .filter((file) => file.startsWith(directory))
          .map((file) => file.slice(directory.length))
          .filter((file) => !file.startsWith(".generated/"))
          .toSorted();
        return files;
      },
      async read(file) {
        if (!(await this.list()).includes(file)) return undefined;
        return git(root, ["show", `${commit}:${directory}${file}`]);
      },
    },
  };
}
