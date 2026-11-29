/**
 * `fetch` as a source: the response is labelled by the declared external source.
 */
import type { SubjectId } from "@consentedge/schema";
import * as v from "valibot";
import { FlowError } from "../errors.ts";
import { seal, type AnyLabelled } from "../labelled.ts";
import type { Runtime } from "../runtime.ts";
import type { ExternalSource } from "../stores.ts";

/**
 * Framework-internal: GETs JSON from a declared external source and labels it. `subjects` are
 * who the response is about; empty for data about nobody.
 */
export async function fetchFrom(
  runtime: Runtime,
  source: ExternalSource<string, unknown>,
  url: string,
  subjects: readonly SubjectId[],
): Promise<AnyLabelled> {
  const target = new URL(url);
  if (target.protocol !== "https:" || !source.hosts.includes(target.hostname)) {
    throw new FlowError(
      "recipient_not_declared",
      `${source.id}: ${target.hostname} is not a host of this source`,
    );
  }
  const response = await runtime.fetch(target, { headers: { accept: "application/json" } });
  if (!response.ok) {
    throw new FlowError("input_invalid", `${source.id}: answered ${response.status}`);
  }
  const parsed = v.safeParse(source.schema, await response.json());
  if (!parsed.success) {
    throw new FlowError("input_invalid", `${source.id}: the response does not validate`);
  }
  const base = runtime.index.storeAll(source.id);
  return seal(
    parsed.output,
    Object.freeze({
      class: base.class,
      owner: base.owner,
      subjects: subjects.toSorted(),
      categories: base.items,
      purposes: base.purposes,
      sources: [source.id],
      lineage: [],
    }),
  );
}
