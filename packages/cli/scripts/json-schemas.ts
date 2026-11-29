/**
 * JSON Schemas of the declaration files, derived from the Valibot schemas.
 */
import { toJsonSchema } from "@valibot/to-json-schema";
import { FILE_SCHEMAS } from "../src/format/schemas.ts";

const TITLES: Readonly<Record<keyof typeof FILE_SCHEMAS, string>> = {
  consentedge: "privacy/consentedge.yaml: the settings of one app",
  purpose: "privacy/purposes/<name>.yaml: the declaration of one purpose",
  stores: "privacy/stores.yaml: every place data rests",
  lowering: "privacy/lowering.yaml: lowering processors",
  features: "privacy/features.yaml: app capabilities and the purposes each needs",
};

/**
 * The content of every published JSON Schema file, by file name. Rules that JSON Schema cannot
 * express (distinct list members, durations, rules across files) are left to the CLI.
 */
export function renderJsonSchemas(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(FILE_SCHEMAS).map(([name, schema]) => {
      const { $schema, ...rest } = toJsonSchema(schema, { errorMode: "ignore" });
      const document = { $schema, title: TITLES[name as keyof typeof FILE_SCHEMAS], ...rest };
      return [`${name}.schema.json`, `${JSON.stringify(document, null, 2)}\n`];
    }),
  );
}
