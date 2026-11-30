/**
 * What the commands share: where the project is.
 */
import path from "node:path";
import type { CliIo } from "../io.ts";

/** The project root: `--root` resolved against the working directory, or the working directory. */
export function resolveRoot(io: CliIo, root: string | undefined): string {
  return path.resolve(io.cwd, root ?? ".");
}
