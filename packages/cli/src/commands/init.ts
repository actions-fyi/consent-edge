/**
 * `consentedge init`: scaffolds a `PRIVACY.md` with a commented example and a workflow that runs
 * the check. It needs no token and no backend.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isAppSlug } from "@consentedge/schema";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit-codes.ts";
import { privacyTemplate, workflowTemplate } from "../init/templates.ts";
import type { CliIo } from "../io.ts";
import { resolveRoot } from "./project.ts";

/** Options of `consentedge init`. */
export interface InitOptions {
  root?: string | undefined;
  /** The app's slug. Default: derived from the directory name. */
  app?: string | undefined;
  /** Overwrite files that exist. */
  force?: boolean | undefined;
}

/** The longest slug taken from a directory name. */
const MAX_SLUG = 64;

function slugFrom(directory: string): string {
  const slug = path
    .basename(directory)
    .toLowerCase()
    // Everything that is not a lowercase letter or a digit becomes "-": "My App" gives "my-app".
    .replace(/[^a-z0-9]+/g, "-")
    // No "-" at either end: "-my-app-" gives "my-app".
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG);
  return isAppSlug(slug) ? slug : "app";
}

async function exists(file: string): Promise<boolean> {
  try {
    await readFile(file);
    return true;
  } catch {
    return false;
  }
}

/** The `init` command. Existing files are kept unless `--force` is given. */
export async function initCommand(io: CliIo, options: InitOptions): Promise<ExitCode> {
  const root = resolveRoot(io, options.root);
  const app = options.app ?? slugFrom(root);
  if (!isAppSlug(app)) {
    throw new UsageError('--app expects a slug of lowercase letters, digits and "-"');
  }
  for (const file of [privacyTemplate(app), workflowTemplate()]) {
    const target = path.join(root, file.path);
    if (!options.force && (await exists(target))) {
      io.stdout(`kept     ${file.path} (exists)\n`);
      continue;
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.content);
    io.stdout(`created  ${file.path}\n`);
  }
  io.stdout(
    [
      "",
      "Next:",
      "  - Describe what the app does in PRIVACY.md: one declaration per unit of consent.",
      "  - Tie the code to the declarations with the SDK.",
      '  - Run "consentedge update": it writes consentedge.lock.json, routes.json and',
      "    consentedge.build.ts. Commit them.",
      '  - "consentedge check" then fails in CI when code and declarations drift apart.',
      "",
    ].join("\n"),
  );
  return EXIT.ok;
}
