/**
 * `consentedge build`: writes the compiled manifest and the TypeScript module the app imports.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_MODULE_PATH } from "../format/schemas.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit-codes.ts";
import { renderManifestJson, renderModule } from "../generate/render.ts";
import type { CliIo } from "../io.ts";
import { PRIVACY_DIR } from "../source/reader.ts";
import {
  compileProject,
  parseCommit,
  printDiagnostics,
  printInvalid,
  resolveRoot,
} from "./project.ts";

/** Where `build` writes the manifest, relative to the project root. */
export const MANIFEST_PATH = `${PRIVACY_DIR}/.generated/manifest.json`;

/** Options of `consentedge build`. */
export interface BuildOptions {
  root?: string | undefined;
  /** Path of the TypeScript module, relative to the project root. Overrides `build.module`. */
  module?: string | undefined;
  /** The commit to stamp the manifest with. Default: the placeholder `0000000`. */
  commit?: string | undefined;
  /** Write nothing; fail if a generated file is missing or differs. */
  check?: boolean | undefined;
}

async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function write(file: string, content: string): Promise<boolean> {
  if ((await readText(file)) === content) return false;
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  return true;
}

/**
 * The `build` command. Output depends only on the declarations and on `--commit`, so the module
 * can be checked in. With `--check` the module must exist and be current; `manifest.json` is
 * compared only if it exists, because its directory is ignored by git by default.
 */
export async function buildCommand(io: CliIo, options: BuildOptions): Promise<ExitCode> {
  const root = resolveRoot(io, options.root);
  const commit = options.commit === undefined ? undefined : parseCommit(options.commit);
  const compiled = await compileProject(root, commit);
  if (!compiled.ok) {
    printDiagnostics(io, [...compiled.errors, ...compiled.warnings]);
    printInvalid(io, compiled.errors);
    return EXIT.invalid;
  }
  printDiagnostics(io, compiled.warnings);

  const modulePath = options.module ?? compiled.config.build?.module ?? DEFAULT_MODULE_PATH;
  const moduleFile = path.resolve(root, modulePath);
  if (path.relative(root, moduleFile).startsWith("..")) {
    throw new UsageError(`The module path ${modulePath} is outside the project`);
  }
  const manifestFile = path.resolve(root, MANIFEST_PATH);
  const moduleText = renderModule(compiled.manifest, compiled.sections);
  const manifestText = renderManifestJson(compiled.manifest);

  if (options.check) {
    const stale: string[] = [];
    const currentModule = await readText(moduleFile);
    if (currentModule === undefined) stale.push(`${modulePath} does not exist`);
    else if (currentModule !== moduleText) stale.push(`${modulePath} is stale`);
    const currentManifest = await readText(manifestFile);
    if (currentManifest !== undefined && currentManifest !== manifestText) {
      stale.push(`${MANIFEST_PATH} is stale`);
    }
    if (stale.length === 0) {
      io.stdout(`${modulePath} is up to date (manifest ${compiled.hash}).\n`);
      return EXIT.ok;
    }
    for (const line of stale) io.stderr(`${line}\n`);
    io.stderr('Run "consentedge build" and commit the result.\n');
    return EXIT.failed;
  }

  const ignoreFile = path.join(path.dirname(manifestFile), ".gitignore");
  if ((await readText(ignoreFile)) === undefined) {
    await write(ignoreFile, "# Build output of consentedge. Remove this file to check it in.\n*\n");
  }
  const wroteManifest = await write(manifestFile, manifestText);
  const wroteModule = await write(moduleFile, moduleText);
  io.stdout(`${MANIFEST_PATH}: ${wroteManifest ? "written" : "unchanged"}\n`);
  io.stdout(`${modulePath}: ${wroteModule ? "written" : "unchanged"}\n`);
  io.stdout(`Manifest ${compiled.hash}, ${Object.keys(compiled.sections).length} sections.\n`);
  return EXIT.ok;
}
