/**
 * Writes `schemas/<name>.schema.json` from the Valibot schemas of the declaration files, for
 * editor support. Run with `pnpm --filter @consentedge/cli schemas`; a test fails when the files
 * are stale.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { renderJsonSchemas } from "./json-schemas.ts";

const directory = new URL("../schemas/", import.meta.url);
await mkdir(directory, { recursive: true });
for (const [name, content] of Object.entries(renderJsonSchemas())) {
  await writeFile(new URL(name, directory), content);
}
