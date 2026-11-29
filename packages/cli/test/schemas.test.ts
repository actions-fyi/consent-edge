import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { INSTRUMENTS, TIERS } from "@consentedge/schema";
import { expect, test } from "vitest";
import { renderJsonSchemas } from "../scripts/json-schemas.ts";
import { privacyTemplates } from "../src/init/templates.ts";
import { SAMPLE_APP } from "./helpers.ts";

const DIRECTORY = fileURLToPath(new URL("../schemas", import.meta.url));

interface JsonSchema {
  title: string;
  required?: string[];
  additionalProperties?: boolean;
  properties: Record<string, { enum?: string[]; description?: string }>;
}

test("the published JSON Schemas are current (pnpm --filter @consentedge/cli schemas)", async () => {
  const rendered = renderJsonSchemas();
  expect((await readdir(DIRECTORY)).toSorted()).toEqual(Object.keys(rendered).toSorted());
  for (const [name, content] of Object.entries(rendered)) {
    const published = JSON.parse(await readFile(path.join(DIRECTORY, name), "utf8")) as unknown;
    expect(published, name).toEqual(JSON.parse(content));
  }
});

test("the purpose schema carries the protocol's vocabulary and helps the editor", () => {
  const schema = JSON.parse(renderJsonSchemas()["purpose.schema.json"] as string) as JsonSchema;
  expect(schema.additionalProperties).toBe(false);
  expect(schema.required).toEqual(["class", "owner", "instrument", "optional", "revision", "data"]);
  expect(schema.properties["instrument"]?.enum).toEqual([...INSTRUMENTS]);
  for (const [name, property] of Object.entries(schema.properties)) {
    expect(property.description, name).toBeTypeOf("string");
  }
  const settings = JSON.parse(
    renderJsonSchemas()["consentedge.schema.json"] as string,
  ) as JsonSchema;
  expect(settings.properties["tier"]?.enum).toEqual([...TIERS]);
  expect(settings.required).toEqual(["app", "core", "locales", "regions"]);
});

test("every YAML file of the sample app and of the scaffold names a schema that exists", async () => {
  const published = new Set(await readdir(DIRECTORY));
  const privacy = path.join(SAMPLE_APP, "privacy");
  const sample: string[] = [];
  for (const entry of await readdir(privacy, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".yaml")) {
      const file = path.join(entry.parentPath, entry.name);
      const schema = /^# yaml-language-server: \$schema=(\S+)\n/.exec(
        await readFile(file, "utf8"),
      )?.[1];
      expect(schema, file).toBeDefined();
      // In the sample app the path is relative and must resolve to the published file.
      expect(path.dirname(path.resolve(path.dirname(file), schema as string))).toBe(DIRECTORY);
      sample.push(path.basename(schema as string));
    }
  }
  expect(sample.toSorted()).toEqual(
    [
      "consentedge",
      "features",
      "lowering",
      "purpose",
      "purpose",
      "purpose",
      "purpose",
      "stores",
    ].map((name) => `${name}.schema.json`),
  );
  for (const name of sample) expect(published.has(name)).toBe(true);
  for (const template of privacyTemplates({ app: "a", core: "https://c.example" })) {
    const schema = /\$schema=\S+\/([a-z]+\.schema\.json)\n/.exec(template.content)?.[1];
    if (template.path.endsWith(".yaml"))
      expect(published.has(schema as string), template.path).toBe(true);
  }
});
