/**
 * Bundle entry: the read-only part as a gate would use it: one definition, one queue, one KV
 * namespace, restore and log. What tree-shaking leaves of `@consentedge/flow/read`.
 */
import * as v from "valibot";
import { defineReader, type Reader } from "../../src/read.ts";
import { manifest, type ExampleManifest } from "../../example/src/manifest.ts";

const source = defineReader(manifest, {
  recipients: { mailer: [], "sms-gateway": [], "crash-collector": [], "partner-network": [] },
});
const jobs = source.queue("queue:newsletter-jobs", { binding: "JOBS", schema: v.unknown() });
const stats = source.kv("kv:stats", { binding: "STATS", schema: v.unknown() });

/** Restores a queue message and a KV entry, and logs their labels. */
export async function read(env: object, body: unknown): Promise<Reader<ExampleManifest>> {
  const reader = source.open(env);
  const job = reader.receive(jobs, body);
  const counts = await reader.kvGet(stats, "locales");
  reader.log("gate.read", { job, subjects: job.label.subjects, counts: counts ?? null });
  return reader;
}
