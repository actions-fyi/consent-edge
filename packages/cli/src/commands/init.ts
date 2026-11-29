/**
 * `consentedge init`: scaffolds `privacy/`, a workflow and a CODEOWNERS hint in an app's
 * repository.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isAppSlug } from "@consentedge/schema";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit-codes.ts";
import {
  CODEOWNERS_LINE,
  CODEOWNERS_PATHS,
  codeownersTemplate,
  privacyTemplates,
  workflowTemplate,
  type TemplateFile,
} from "../init/templates.ts";
import type { CliIo } from "../io.ts";
import { resolveRoot } from "./project.ts";

/** Options of `consentedge init`. */
export interface InitOptions {
  root?: string | undefined;
  /** The app's slug. Default: derived from the directory name. */
  app?: string | undefined;
  /** Core's base URL. Default: a placeholder to replace. */
  core?: string | undefined;
  /** Overwrite files that exist. */
  force?: boolean | undefined;
}

/** The placeholder written when `--core` is not given. */
export const PLACEHOLDER_CORE = "https://consent.example.com";

function slugFrom(directory: string): string {
  const slug = path
    .basename(directory)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return isAppSlug(slug) ? slug : "app";
}

async function exists(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * The `init` command. Existing files are kept unless `--force` is given. An existing CODEOWNERS
 * file is never changed; the line to add is printed instead.
 */
export async function initCommand(io: CliIo, options: InitOptions): Promise<ExitCode> {
  const root = resolveRoot(io, options.root);
  const app = options.app ?? slugFrom(root);
  if (!isAppSlug(app)) {
    throw new UsageError(`--app expects a slug of lowercase letters, digits and "-", got ${app}`);
  }
  const core = options.core ?? PLACEHOLDER_CORE;
  if (!/^https?:\/\/\S+$/.test(core) || !URL.canParse(core)) {
    throw new UsageError(`--core expects an http(s) URL, got ${core}`);
  }

  const files: TemplateFile[] = [...privacyTemplates({ app, core }), workflowTemplate()];
  const owners = (
    await Promise.all(
      CODEOWNERS_PATHS.map(async (file) => ({ file, text: await exists(path.join(root, file)) })),
    )
  ).find((candidate) => candidate.text !== undefined);
  if (!owners) files.push(codeownersTemplate());

  for (const file of files) {
    const target = path.join(root, file.path);
    if (!options.force && (await exists(target)) !== undefined) {
      io.stdout(`kept     ${file.path} (exists)\n`);
      continue;
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.content);
    io.stdout(`created  ${file.path}\n`);
  }

  io.stdout("\nNext:\n");
  if (options.core === undefined) {
    io.stdout(`  - Set "core" in privacy/consentedge.yaml (now ${PLACEHOLDER_CORE}).\n`);
  }
  if (!owners?.text?.includes("privacy/")) {
    io.stdout(
      `  - Make the privacy contact a code owner: add "${CODEOWNERS_LINE}" to ${owners?.file ?? CODEOWNERS_PATHS[0]}.\n`,
    );
  }
  io.stdout(
    "  - Describe your purposes in privacy/purposes/, then run: consentedge build && consentedge check --no-base\n",
  );
  return EXIT.ok;
}
