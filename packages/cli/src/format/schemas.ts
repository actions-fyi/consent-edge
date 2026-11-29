/**
 * The declaration format: Valibot schemas for the YAML files an app keeps under `privacy/`
 * (protocol §3 says declarations live there; this package defines the files). Members that also
 * exist in the manifest reuse the schemas of `@consentedge/schema`, so the two cannot drift.
 */
import {
  AppSlugSchema,
  FeatureSchema,
  LocaleSchema,
  LoweringSchema,
  PurposeIdSchema,
  PurposeSchema,
  RegionSchema,
  SectionRefSchema,
  StoreSchema,
  TierSchema,
} from "@consentedge/schema";
import * as v from "valibot";

function distinct(values: readonly unknown[]): boolean {
  return new Set(values).size === values.length;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.search === "";
  } catch {
    return false;
  }
}

/** A path inside the project, relative, with forward slashes and no `..` segment. */
const RelativePathSchema = v.pipe(
  v.string(),
  v.regex(
    /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[^\s\\]+$/,
    "Expected a relative path without . or .. segments",
  ),
  v.maxLength(256),
);

/** The default path of the generated TypeScript module, relative to the project root. */
export const DEFAULT_MODULE_PATH = "src/consentedge.generated.ts";

/** Valibot schema for `privacy/consentedge.yaml`: the settings of one app. */
export const ConfigFileSchema = v.strictObject({
  app: v.pipe(AppSlugSchema, v.description("The app's slug (protocol §2), as core knows it.")),
  core: v.pipe(
    v.string(),
    v.regex(/^https?:\/\//, "Expected an http(s) URL"),
    v.check((value) => isHttpUrl(value), "Expected an http(s) URL without a query"),
    v.description("Base URL of the deployment's core Worker."),
  ),
  locales: v.pipe(
    v.array(LocaleSchema),
    v.minLength(1),
    v.check((values) => distinct(values), "Locales must be distinct"),
    v.description("The locales the app's documents are published in. The first is the default."),
  ),
  regions: v.pipe(
    v.array(RegionSchema),
    v.minLength(1),
    v.check((values) => distinct(values), "Regions must be distinct"),
    v.description("The regions the app's documents are published for."),
  ),
  tier: v.exactOptional(
    v.pipe(
      TierSchema,
      v.description(
        "The tier the author declares for the change under review (protocol §4). Overridden by --tier.",
      ),
    ),
  ),
  build: v.exactOptional(
    v.strictObject({
      module: v.exactOptional(
        v.pipe(
          RelativePathSchema,
          v.description(
            `Where "consentedge build" writes the TypeScript module, relative to the project root. Default: ${DEFAULT_MODULE_PATH}.`,
          ),
        ),
      ),
    }),
  ),
  variables: v.exactOptional(
    v.pipe(
      v.record(
        v.pipe(
          v.string(),
          v.regex(
            /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*$/,
            "Expected a variable name such as controller.name",
          ),
        ),
        v.pipe(v.string(), v.maxLength(2000)),
      ),
      v.description(
        "Values for the template variables in sections, e.g. controller.name. Resolved when the declarations are compiled.",
      ),
    ),
  ),
});
/** The parsed content of `privacy/consentedge.yaml`. */
export type ConfigFile = v.InferOutput<typeof ConfigFileSchema>;

/**
 * Valibot schema for the `section` member of a purpose file: the path of the Markdown file,
 * relative to `privacy/`, or an object that adds the variant members of the manifest's section
 * reference. The hash is computed, never written.
 */
export const SectionDeclarationSchema = v.union([
  SectionRefSchema.entries.path,
  v.strictObject({
    path: SectionRefSchema.entries.path,
    regions: SectionRefSchema.entries.regions,
    locale: SectionRefSchema.entries.locale,
  }),
]);

/**
 * Valibot schema for `privacy/purposes/<name>.yaml`: one declaration (glossary: Declaration). The
 * purpose's ID is `<app>/<name>`, from the file name. `id` is only written for a catalogue
 * purpose (`cat/<vendor>/<name>`).
 */
export const PurposeFileSchema = v.strictObject({
  id: v.exactOptional(
    v.pipe(
      PurposeIdSchema,
      v.description(
        "Only for catalogue purposes (cat/<vendor>/<name>). Otherwise the ID is <app>/<file name>.",
      ),
    ),
  ),
  class: v.pipe(PurposeSchema.entries.class, v.description("Data class (glossary).")),
  owner: v.pipe(PurposeSchema.entries.owner, v.description("Who the data belongs to.")),
  instrument: v.pipe(
    PurposeSchema.entries.instrument,
    v.description("What permits the purpose. Changing it is a breaking change."),
  ),
  optional: v.pipe(
    PurposeSchema.entries.optional,
    v.description("Whether a subject may decline. Making a purpose required is breaking."),
  ),
  revision: v.pipe(
    PurposeSchema.entries.revision,
    v.description("Counter raised by every breaking change, and only by one (protocol §4)."),
  ),
  data: v.pipe(
    PurposeSchema.entries.data,
    v.description("Data items and what the purpose does with each: collect, store, use, share."),
  ),
  recipients: v.exactOptional(
    v.pipe(
      PurposeSchema.entries.recipients,
      v.description("Third parties the purpose shares data with. Default: none."),
    ),
  ),
  retention: v.exactOptional(
    v.pipe(
      PurposeSchema.entries.retention.wrapped,
      v.description("ISO 8601 duration, e.g. P90D. Without it there is no declared limit."),
    ),
  ),
  routes: v.exactOptional(
    v.pipe(
      PurposeSchema.entries.routes.wrapped,
      v.description("Request paths that serve the purpose; * stands for any run of characters."),
    ),
  ),
  cookies: v.exactOptional(
    v.pipe(PurposeSchema.entries.cookies.wrapped, v.description("Cookies the purpose sets.")),
  ),
  section: v.exactOptional(
    v.pipe(
      SectionDeclarationSchema,
      v.description("The purpose's legal text: a Markdown file, relative to privacy/."),
    ),
  ),
});
/** The parsed content of one purpose file. */
export type PurposeFile = v.InferOutput<typeof PurposeFileSchema>;

/** Valibot schema for `privacy/stores.yaml`: every place data rests (glossary: Store). */
export const StoresFileSchema = v.strictObject({
  stores: v.pipe(
    v.array(StoreSchema),
    v.description("Stores, each with the data items it holds and the purposes of every item."),
  ),
});
/** The parsed content of `privacy/stores.yaml`. */
export type StoresFile = v.InferOutput<typeof StoresFileSchema>;

/** Valibot schema for `privacy/lowering.yaml` (glossary: Lowering processor). */
export const LoweringFileSchema = v.strictObject({
  lowering: v.pipe(
    v.array(LoweringSchema),
    v.description("Lowering processors. A new one is always flagged for review."),
  ),
});
/** The parsed content of `privacy/lowering.yaml`. */
export type LoweringFile = v.InferOutput<typeof LoweringFileSchema>;

/** Valibot schema for the optional `privacy/features.yaml` (glossary: Feature). */
export const FeaturesFileSchema = v.strictObject({
  features: v.pipe(
    v.array(FeatureSchema),
    v.description("App capabilities and the purposes each needs."),
  ),
});
/** The parsed content of `privacy/features.yaml`. */
export type FeaturesFile = v.InferOutput<typeof FeaturesFileSchema>;

/** The file schemas by the name of the JSON Schema published for each (`schemas/<name>.schema.json`). */
export const FILE_SCHEMAS = {
  consentedge: ConfigFileSchema,
  purpose: PurposeFileSchema,
  stores: StoresFileSchema,
  lowering: LoweringFileSchema,
  features: FeaturesFileSchema,
} as const;
