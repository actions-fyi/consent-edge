import { env } from "cloudflare:workers";
import type { PurposeIn } from "../../src/index.ts";
import { reveal, type AnyLabelled } from "../../src/labelled.ts";
import { memoryLineage } from "../../src/lineage.ts";
import { app } from "../../example/src/app.ts";
import { userSubject } from "../../example/src/draft.ts";
import type { ExampleManifest } from "../../example/src/manifest.ts";
import { type ExampleFlow } from "../../example/src/open.ts";
import { ensureSchema } from "../../example/src/schema.ts";

type Purpose = PurposeIn<ExampleManifest>;

/** Empties and recreates the example's tables. Tests share one local database per file. */
export async function resetDatabase(): Promise<void> {
  await env.DB.batch(
    ["users", "grants", "lineage"].map((table) => env.DB.prepare(`DROP TABLE IF EXISTS ${table}`)),
  );
  await ensureSchema(env.DB);
}

/** Inserts a user through the raw binding: test fixtures are not a flow. */
export async function seedUser(id: string, email: string, locale: string): Promise<void> {
  await env.DB.prepare("INSERT OR REPLACE INTO users (id, email, locale) VALUES (?1, ?2, ?3)")
    .bind(id, email, locale)
    .run();
}

/** Entitles a user to purposes in the grants table. */
export async function grant(id: string, ...purposes: Purpose[]): Promise<void> {
  const insert = env.DB.prepare("INSERT OR REPLACE INTO grants (subject, purpose) VALUES (?1, ?2)");
  await env.DB.batch(purposes.map((purpose) => insert.bind(userSubject(id), purpose)));
}

/** A facade over the real bindings whose entitlements are a fixed set of `subject purpose` pairs. */
export function openFlow(entitled: readonly string[] | "everyone" = "everyone"): {
  flow: ExampleFlow;
  lineage: ReturnType<typeof memoryLineage>;
  asked: string[];
} {
  const lineage = memoryLineage();
  const asked: string[] = [];
  const flow = app.open(env, {
    entitled(subject, purpose) {
      asked.push(`${subject} ${purpose}`);
      return entitled === "everyone" || entitled.includes(`${subject} ${purpose}`);
    },
    record: lineage.record,
  });
  return { flow, lineage, asked };
}

/** The raw value of a labelled value. Tests only: application code has no such function. */
export function raw(labelled: AnyLabelled | undefined): unknown {
  if (labelled === undefined) throw new TypeError("Expected a labelled value, got undefined");
  return reveal(labelled);
}

/** The lineage rows stored for a subject: `processor outcome`, sorted. */
export async function lineageOf(id: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT processor, outcome FROM lineage WHERE subject = ?1 ORDER BY processor, outcome",
  )
    .bind(userSubject(id))
    .all<{ processor: string; outcome: string }>();
  return results.map((row) => `${row.processor} ${row.outcome}`);
}
