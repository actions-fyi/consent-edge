/**
 * Where the declaration files come from. The compiler reads through this interface, so the same
 * code compiles the working tree and a git ref.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/** The name of the directory that holds the declarations, relative to the project root (protocol §3). */
export const PRIVACY_DIR = "privacy";

/** Read access to the files under one `privacy/` directory. Paths use forward slashes. */
export interface SourceReader {
  /** Every file under `privacy/`, as paths relative to it, sorted. Empty when it does not exist. */
  list(): Promise<string[]>;
  /** The text of one file (UTF-8), or `undefined` when it does not exist. */
  read(file: string): Promise<string | undefined>;
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR";
}

/** A reader for `<root>/privacy` in the file system. Generated files (`.generated/`) are left out. */
export function fileSystemReader(root: string): SourceReader {
  const directory = path.resolve(root, PRIVACY_DIR);
  return {
    async list() {
      try {
        const entries = await readdir(directory, { recursive: true, withFileTypes: true });
        return entries
          .filter((entry) => entry.isFile())
          .map((entry) =>
            path
              .relative(directory, path.join(entry.parentPath, entry.name))
              .split(path.sep)
              .join("/"),
          )
          .filter((file) => !file.startsWith(".generated/"))
          .toSorted();
      } catch (error) {
        if (isMissing(error)) return [];
        throw error;
      }
    },
    async read(file) {
      try {
        return await readFile(path.join(directory, file), "utf8");
      } catch (error) {
        if (isMissing(error)) return undefined;
        throw error;
      }
    },
  };
}

/** A reader over files held in memory, keyed by path relative to `privacy/`. For tests and tools. */
export function memoryReader(files: Readonly<Record<string, string>>): SourceReader {
  return {
    list: () => Promise.resolve(Object.keys(files).toSorted()),
    read: (file) => Promise.resolve(Object.hasOwn(files, file) ? files[file] : undefined),
  };
}
