/**
 * The compile step: declarations under `privacy/` in, manifest and section texts out (protocol
 * §3: "The CLI compiles them into a manifest").
 */
import {
  hashManifest,
  OPERATIONS,
  PROTOCOL_VERSION,
  validateManifest,
  type Hash,
  type Manifest,
  type ManifestInput,
  type ManifestIssue,
} from "@consentedge/schema";
import { sortDiagnostics, type Diagnostic } from "../diagnostics.ts";
import type { ConfigFile } from "../format/schemas.ts";
import type { YamlSource } from "../format/yaml.ts";
import type { SourceReader } from "../source/reader.ts";
import { displayPath, FILES, loadDeclarations, type LoadedDeclarations } from "./load.ts";
import { compileSection } from "./sections.ts";

/**
 * The `commit` of a manifest compiled without one. A manifest must name a commit (protocol §3);
 * a file that is checked in cannot name the commit that contains it.
 */
export const PLACEHOLDER_COMMIT = "0000000";

/** Options of {@link compileDeclarations}. */
export interface CompileOptions {
  /** Where the files come from: `fileSystemReader(root)`, a git ref, or memory. */
  reader: SourceReader;
  /** The commit the manifest is stamped with. Default: {@link PLACEHOLDER_COMMIT}. */
  commit?: string;
}

/** What a successful compilation yields. */
export interface Compiled {
  /** The manifest, valid by `validateManifest`, in stable order. */
  manifest: Manifest;
  /** `hashManifest(manifest)`. */
  hash: Hash;
  /** The normalised text of every section the manifest references, by hash, in hash order. */
  sections: Record<Hash, string>;
  /** The content of `privacy/consentedge.yaml`. */
  config: ConfigFile;
}

/** The outcome of {@link compileDeclarations}. */
export type CompileResult =
  | ({ ok: true; warnings: Diagnostic[] } & Compiled)
  | { ok: false; errors: Diagnostic[]; warnings: Diagnostic[] };

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sorted(values: readonly string[]): string[] {
  return [...values].toSorted(compare);
}

function sortedRecord<T>(
  record: Readonly<Record<string, T>>,
  map: (value: T) => T,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record)
      .toSorted(([a], [b]) => compare(a, b))
      .map(([key, value]) => [key, map(value)]),
  );
}

/** Sorts a list by a key and remembers where each entry was, to map problems back to the file. */
function sortedBy<T>(
  values: readonly T[],
  key: (value: T) => string,
): { value: T; index: number }[] {
  return values
    .map((value, index) => ({ value, index }))
    .toSorted((a, b) => compare(key(a.value), key(b.value)) || a.index - b.index);
}

/**
 * True for a path the compiler reads a section from: a Markdown file under `sections/`, with no
 * `.` or `..` segment, so that nothing outside `privacy/sections/` can end up in a manifest.
 */
function isSectionPath(file: string): boolean {
  const segments = file.split("/");
  return (
    segments.length > 1 &&
    segments[0] === FILES.sections &&
    file.endsWith(".md") &&
    !file.includes("\\") &&
    segments.every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
}

/** A manifest under construction, with the way back from a manifest path to a source file. */
interface Assembly {
  input: ManifestInput;
  sections: Map<Hash, string>;
  /** Maps the first two segments of a manifest path to a file and a path in it. */
  origin(
    collection: string,
    index: number,
  ): { source: YamlSource; path: (string | number)[] } | undefined;
}

async function assemble(
  declarations: LoadedDeclarations,
  reader: SourceReader,
  commit: string,
  errors: Diagnostic[],
): Promise<Assembly> {
  const config = declarations.config.value;
  const sections = new Map<Hash, string>();
  const purposes = sortedBy(declarations.purposes, (purpose) => purpose.id);
  const stores = sortedBy(declarations.stores.value.stores, (store) => store.id);
  const lowering = sortedBy(declarations.lowering.value.lowering, (entry) => entry.processor);
  const features = sortedBy(declarations.features?.value.features ?? [], (feature) => feature.id);

  const manifestPurposes: ManifestInput["purposes"] = [];
  for (const { value: purpose } of purposes) {
    const file = purpose.value;
    const report = (code: string, path: (string | number)[], message: string): void => {
      const position = purpose.source.locate(path);
      errors.push({
        severity: "error",
        code,
        file: purpose.source.file,
        line: position.line,
        column: position.column,
        message,
      });
    };

    let section: ManifestInput["purposes"][number]["section"];
    if (file.section !== undefined) {
      const declared = typeof file.section === "string" ? { path: file.section } : file.section;
      if (declared.locale !== undefined && !config.locales.includes(declared.locale)) {
        report(
          "unknown_locale",
          ["section", "locale"],
          `Locale ${declared.locale} is not among the locales in ${displayPath(FILES.config)} (${config.locales.join(", ")})`,
        );
      }
      for (const [index, region] of (declared.regions ?? []).entries()) {
        if (!config.regions.includes(region)) {
          report(
            "unknown_region",
            ["section", "regions", index],
            `Region ${region} is not among the regions in ${displayPath(FILES.config)} (${config.regions.join(", ")})`,
          );
        }
      }
      const pathAt = typeof file.section === "string" ? ["section"] : ["section", "path"];
      const compiled = isSectionPath(declared.path)
        ? await compileSection(reader, declared.path, config.variables ?? {}, errors)
        : "outside";
      if (compiled === "outside") {
        report(
          "section_path",
          pathAt,
          `Sections are Markdown files under ${displayPath(FILES.sections)}/: expected a path such as ${FILES.sections}/${purpose.id.split("/").at(-1)}.md, got ${declared.path}`,
        );
      } else if (compiled === "missing") {
        report(
          "missing_section",
          pathAt,
          `Section file ${displayPath(declared.path)} does not exist`,
        );
      } else if (compiled !== "invalid") {
        sections.set(compiled.hash, compiled.text);
        section = {
          path: declared.path,
          hash: compiled.hash,
          ...(declared.regions === undefined ? {} : { regions: sorted(declared.regions) }),
          ...(declared.locale === undefined ? {} : { locale: declared.locale }),
        };
      }
    }

    manifestPurposes.push({
      id: purpose.id,
      class: file.class,
      owner: file.owner,
      instrument: file.instrument,
      optional: file.optional,
      revision: file.revision,
      data: sortedRecord(file.data, (operations) =>
        [...operations].toSorted((a, b) => OPERATIONS.indexOf(a) - OPERATIONS.indexOf(b)),
      ),
      recipients: sorted(file.recipients ?? []),
      ...(file.retention === undefined ? {} : { retention: file.retention }),
      ...(file.routes?.length ? { routes: sorted(file.routes) } : {}),
      ...(file.cookies?.length ? { cookies: sorted(file.cookies) } : {}),
      ...(section === undefined ? {} : { section }),
    });
  }

  const input: ManifestInput = {
    v: PROTOCOL_VERSION,
    app: config.app,
    commit,
    purposes: manifestPurposes,
    stores: stores.map(({ value: store }) => ({
      id: store.id,
      ...(store.subjectKey === undefined ? {} : { subjectKey: store.subjectKey }),
      items: sortedRecord(store.items, sorted),
      ...(store.derivedFrom === undefined ? {} : { derivedFrom: sorted(store.derivedFrom) }),
    })),
    lowering: lowering.map(({ value: entry }) => ({
      processor: entry.processor,
      to: entry.to,
      reason: entry.reason,
    })),
    ...(features.length > 0
      ? {
          features: features.map(({ value: feature }) => ({
            id: feature.id,
            purposes: sorted(feature.purposes),
          })),
        }
      : {}),
  };

  return {
    input,
    sections,
    origin(collection, index) {
      if (collection === "purposes") {
        const purpose = purposes[index]?.value;
        return purpose && { source: purpose.source, path: [] };
      }
      const lists = {
        stores: [declarations.stores.source, stores],
        lowering: [declarations.lowering.source, lowering],
        features: [declarations.features?.source, features],
      } as const;
      if (!Object.hasOwn(lists, collection)) return undefined;
      const [source, entries] = lists[collection as keyof typeof lists];
      const entry = entries[index];
      return source && entry && { source, path: [collection, entry.index] };
    },
  };
}

/** Turns a problem `validateManifest` found into a diagnostic that names the source file and line. */
function locateIssue(issue: ManifestIssue, assembly: Assembly, config: YamlSource): Diagnostic {
  const [collection = "", index = "", ...rest] = issue.path.split(".");
  const origin = assembly.origin(collection, Number(index));
  const source = origin?.source ?? config;
  // Sorting changed the order of list members; only the file's own order finds the line.
  const position = source.locate(origin ? [...origin.path, ...rest] : [collection]);
  return {
    severity: issue.severity,
    code: issue.code,
    file: source.file,
    line: position.line,
    column: position.column,
    message: issue.message,
  };
}

function unusedSections(declarations: LoadedDeclarations, manifest: ManifestInput): Diagnostic[] {
  const used = new Set(manifest.purposes.map((purpose) => purpose.section?.path));
  return declarations.files
    .filter((file) => file.startsWith(`${FILES.sections}/`) && !used.has(file))
    .map((file) => ({
      severity: "warning",
      code: "unused_section",
      file: displayPath(file),
      message: "No purpose names this section",
    }));
}

/**
 * Compiles the declarations of one `privacy/` directory into a manifest and its section texts.
 *
 * Order is stable, so the same declarations always give the same manifest and hash: purposes,
 * stores, features and lowering processors by ID; data items by name; operations in the order
 * `collect`, `store`, `use`, `share`; every other list alphabetically. Empty `routes`, `cookies`
 * and `features` are left out.
 *
 * Problems come back as diagnostics that name file and line; nothing is thrown for invalid
 * declarations. Reading errors other than a missing file are thrown.
 */
export async function compileDeclarations(options: CompileOptions): Promise<CompileResult> {
  const loaded = await loadDeclarations(options.reader);
  if (!loaded.ok) return { ok: false, errors: sortDiagnostics(loaded.errors), warnings: [] };
  const { declarations } = loaded;

  const errors: Diagnostic[] = [];
  const assembly = await assemble(
    declarations,
    options.reader,
    options.commit ?? PLACEHOLDER_COMMIT,
    errors,
  );
  const validation = validateManifest(assembly.input);
  const located = (issues: readonly ManifestIssue[]): Diagnostic[] =>
    issues.map((issue) => locateIssue(issue, assembly, declarations.config.source));
  const warnings = sortDiagnostics([
    ...located(validation.warnings),
    ...unusedSections(declarations, assembly.input),
  ]);
  if (!validation.ok) {
    // A section that could not be compiled was reported where it is named; that the purpose
    // then has no section is the same problem, not a second one.
    const sectionsBroken = errors.length > 0;
    errors.push(
      ...located(validation.errors).filter(
        (error) => error.code !== "consent_without_section" || !sectionsBroken,
      ),
    );
  }
  if (!validation.ok || errors.length > 0) {
    return { ok: false, errors: sortDiagnostics(errors), warnings };
  }

  const sections: Record<Hash, string> = {};
  for (const hash of [...assembly.sections.keys()].toSorted(compare)) {
    sections[hash] = assembly.sections.get(hash) as string;
  }
  return {
    ok: true,
    manifest: validation.manifest,
    hash: await hashManifest(validation.manifest),
    sections,
    config: declarations.config.value,
    warnings,
  };
}
