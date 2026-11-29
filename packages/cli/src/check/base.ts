/**
 * The base of a check: the last published manifest, from core, from a file or from a git ref.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { hashManifest, validateManifest, type Manifest } from "@consentedge/schema";
import { compileDeclarations } from "../compile/compile.ts";
import { FILES } from "../compile/load.ts";
import { formatDiagnostic } from "../diagnostics.ts";
import { UnavailableError, UsageError } from "../errors.ts";
import { fetchBaseManifest, type CoreClientOptions } from "../remote/core.ts";
import { gitRefSource } from "../source/git.ts";
import type { BaseInfo } from "./evaluate.ts";

/** A base manifest and where it came from. */
export interface Base {
  manifest: Manifest | null;
  info: BaseInfo;
  /**
   * The highest revision each purpose of the app ever had, when the source knows (core does): a
   * purpose that was removed and is declared again must start above it.
   */
  history?: Readonly<Record<string, number>> | undefined;
}

/** The base when nothing was published before. */
export const NO_BASE: Base = { manifest: null, info: { source: "none", hash: null } };

function valid(input: unknown, origin: string): Manifest {
  const validation = validateManifest(input);
  if (validation.ok) return validation.manifest;
  const first = validation.errors[0];
  throw new UnavailableError(
    `The base manifest from ${origin} is not a valid manifest: ${first?.path ?? ""} ${first?.message ?? ""}`,
  );
}

function revisionsOf(json: unknown): Record<string, number> | undefined {
  const revisions = (json as { revisions?: unknown }).revisions;
  if (typeof revisions !== "object" || revisions === null) return undefined;
  const entries = Object.entries(revisions).filter((entry): entry is [string, number] =>
    Number.isSafeInteger(entry[1]),
  );
  return Object.fromEntries(entries);
}

/**
 * Reads the base from a JSON file: a manifest, or the answer of
 * `GET /v1/apps/{app}/manifests/base` or `…/manifests/current` (an object with `manifest`, and
 * `revisions` for the history of removed purposes).
 */
export async function baseFromFile(cwd: string, file: string): Promise<Base> {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(path.resolve(cwd, file), "utf8"));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new UsageError(`Cannot read the base manifest ${file}: ${detail}`);
  }
  const wrapped =
    typeof json === "object" && json !== null && "manifest" in json && !("purposes" in json);
  const manifest = valid(wrapped ? (json as { manifest: unknown }).manifest : json, file);
  return {
    manifest,
    info: { source: "file", from: file, hash: await hashManifest(manifest) },
    history: wrapped ? revisionsOf(json) : undefined,
  };
}

/**
 * Compiles the base from the `privacy/` directory of a git ref. A ref without
 * `privacy/consentedge.yaml` means nothing was declared before. Declarations at the ref that do
 * not compile are an `UnavailableError`.
 */
export async function baseFromGitRef(root: string, ref: string): Promise<Base> {
  const source = await gitRefSource(root, ref);
  if (!(await source.reader.list()).includes(FILES.config)) return NO_BASE;
  const compiled = await compileDeclarations({ reader: source.reader, commit: source.commit });
  if (!compiled.ok) {
    throw new UnavailableError(
      `The declarations at ${ref} do not compile:\n${compiled.errors.map(formatDiagnostic).join("\n")}`,
    );
  }
  return {
    manifest: compiled.manifest,
    info: { source: "git", from: ref, hash: compiled.hash },
  };
}

/**
 * Fetches the base from core: the manifest core will compare the submission with. That is the
 * published manifest, unless a change is approved and waits for its effective date; then it is
 * that change, so that the check and core agree. Nothing published or approved (or an app core
 * does not know) means every purpose is new.
 */
export async function baseFromCore(options: CoreClientOptions): Promise<Base> {
  const current = await fetchBaseManifest(options);
  if (current === null || current.manifest === null) {
    return {
      manifest: null,
      info: { source: "none", from: options.core, hash: null },
      history: current?.revisions,
    };
  }
  const manifest = valid(current.manifest, options.core);
  if (manifest.app !== options.app) {
    throw new UnavailableError(`Core answered with the manifest of app ${manifest.app}`);
  }
  return {
    manifest,
    info: {
      source: "core",
      from: options.core,
      hash: await hashManifest(manifest),
      ...(current.inForce ? {} : { approved: true }),
    },
    history: current.revisions,
  };
}
