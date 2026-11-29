/**
 * Loading the declaration files of one `privacy/` directory: read, parse and validate each
 * against its schema. Nothing is combined here.
 */
import { isPurpose, parsePurpose } from "@consentedge/schema";
import type * as v from "valibot";
import type { Diagnostic } from "../diagnostics.ts";
import {
  ConfigFileSchema,
  FeaturesFileSchema,
  LoweringFileSchema,
  PurposeFileSchema,
  StoresFileSchema,
  type ConfigFile,
  type FeaturesFile,
  type LoweringFile,
  type PurposeFile,
  type StoresFile,
} from "../format/schemas.ts";
import { parseYaml, validateYaml, type YamlSource } from "../format/yaml.ts";
import { PRIVACY_DIR, type SourceReader } from "../source/reader.ts";

/** File names under `privacy/`. */
export const FILES = {
  config: "consentedge.yaml",
  stores: "stores.yaml",
  lowering: "lowering.yaml",
  features: "features.yaml",
  purposes: "purposes",
  sections: "sections",
} as const;

/** A validated file together with its source, for locating later problems. */
export interface Loaded<T> {
  source: YamlSource;
  value: T;
}

/** A purpose file with the ID it declares. */
export interface LoadedPurpose extends Loaded<PurposeFile> {
  id: string;
}

/** Everything read from one `privacy/` directory. */
export interface LoadedDeclarations {
  config: Loaded<ConfigFile>;
  purposes: LoadedPurpose[];
  stores: Loaded<StoresFile>;
  lowering: Loaded<LoweringFile>;
  /** Absent when there is no `features.yaml`. */
  features?: Loaded<FeaturesFile>;
  /** Every file under `privacy/`, relative to it. */
  files: string[];
}

/** The outcome of {@link loadDeclarations}. */
export type LoadResult =
  | { ok: true; declarations: LoadedDeclarations }
  | { ok: false; errors: Diagnostic[] };

/** The path shown in diagnostics for a file under `privacy/`. */
export function displayPath(file: string): string {
  return `${PRIVACY_DIR}/${file}`;
}

async function loadFile<const TSchema extends v.GenericSchema>(
  reader: SourceReader,
  file: string,
  schema: TSchema,
  errors: Diagnostic[],
  missing?: string,
): Promise<Loaded<v.InferOutput<TSchema>> | undefined> {
  const text = await reader.read(file);
  if (text === undefined) {
    if (missing !== undefined) {
      errors.push({
        severity: "error",
        code: "missing_file",
        file: displayPath(file),
        message: missing,
      });
    }
    return undefined;
  }
  const parsed = parseYaml(displayPath(file), text);
  if (!parsed.ok) {
    errors.push(...parsed.diagnostics);
    return undefined;
  }
  const validated = validateYaml(parsed.source, schema);
  if (!validated.ok) {
    errors.push(...validated.diagnostics);
    return undefined;
  }
  return { source: parsed.source, value: validated.value };
}

function purposeId(
  app: string,
  name: string,
  loaded: Loaded<PurposeFile>,
  errors: Diagnostic[],
): string | undefined {
  const fail = (message: string, path: string[] = []): undefined => {
    const position = loaded.source.locate(path);
    errors.push({
      severity: "error",
      code: "purpose_id",
      file: loaded.source.file,
      line: position.line,
      column: position.column,
      message,
    });
    return undefined;
  };
  const own = `${app}/${name}`;
  const declared = loaded.value.id;
  if (declared !== undefined) {
    if (parsePurpose(declared)?.catalogue || declared === own) return declared;
    return fail(
      `id is ${declared}, but a purpose of this app takes its ID from the file name (${own}). Write "id" only for catalogue purposes (cat/<vendor>/<name>)`,
      ["id"],
    );
  }
  if (!isPurpose(own)) {
    return fail(
      `The file name gives the purpose ID ${own}, which is not valid. Use lowercase letters, digits and "-"`,
    );
  }
  return own;
}

/**
 * Reads and validates `consentedge.yaml`, `purposes/*.yaml`, `stores.yaml`, `lowering.yaml` and
 * the optional `features.yaml`. All problems of all files are collected before giving up.
 */
export async function loadDeclarations(reader: SourceReader): Promise<LoadResult> {
  const errors: Diagnostic[] = [];
  const files = await reader.list();

  const config = await loadFile(
    reader,
    FILES.config,
    ConfigFileSchema,
    errors,
    `Not found. Run "consentedge init" to create the ${PRIVACY_DIR}/ directory`,
  );
  const stores = await loadFile(
    reader,
    FILES.stores,
    StoresFileSchema,
    errors,
    'Not found. Write "stores: []" if the app stores nothing',
  );
  const lowering = await loadFile(
    reader,
    FILES.lowering,
    LoweringFileSchema,
    errors,
    'Not found. Write "lowering: []" if the app has no lowering processors',
  );
  const features = await loadFile(reader, FILES.features, FeaturesFileSchema, errors);

  const purposes: LoadedPurpose[] = [];
  for (const file of files.filter((name) => name.startsWith(`${FILES.purposes}/`))) {
    const name = /^purposes\/([^/]+)\.yaml$/.exec(file)?.[1];
    if (name === undefined) {
      errors.push({
        severity: "error",
        code: "unexpected_file",
        file: displayPath(file),
        message: `Purposes are declared in ${PRIVACY_DIR}/${FILES.purposes}/<name>.yaml, one file each, without subdirectories`,
      });
      continue;
    }
    const loaded = await loadFile(reader, file, PurposeFileSchema, errors);
    if (!loaded || !config) continue;
    const id = purposeId(config.value.app, name, loaded, errors);
    if (id !== undefined) purposes.push({ ...loaded, id });
  }

  if (errors.length > 0 || !config || !stores || !lowering) return { ok: false, errors };
  return {
    ok: true,
    declarations: { config, purposes, stores, lowering, ...(features ? { features } : {}), files },
  };
}
