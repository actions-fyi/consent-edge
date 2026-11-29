/**
 * The request body as a source: labelled by the route's declared inputs; undeclared fields are
 * dropped.
 */
import type { SubjectId } from "@consentedge/schema";
import * as v from "valibot";
import { FlowError } from "../errors.ts";
import { seal, type AnyLabelled } from "../labelled.ts";
import type { Runtime } from "../runtime.ts";
import type { BodySource, Fields } from "../stores.ts";

/**
 * Framework-internal: parses a JSON body and labels each declared field. `subject` is who the
 * body is about: the authenticated subject, which only the app knows.
 */
export async function readBody(
  runtime: Runtime,
  source: BodySource<Fields>,
  request: Request,
  subject: SubjectId,
): Promise<Record<string, AnyLabelled>> {
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    throw new FlowError("input_invalid", `${source.id}: the body is not JSON`);
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    throw new FlowError("input_invalid", `${source.id}: the body is not an object`);
  }
  const subjects = Object.freeze([subject]);
  const body: Record<string, AnyLabelled> = {};
  for (const [name, declared] of Object.entries(source.fields)) {
    const parsed = v.safeParse(declared.schema, (json as Record<string, unknown>)[name]);
    if (!parsed.success) {
      throw new FlowError("input_invalid", `${source.id}: field ${name} does not validate`);
    }
    const base = runtime.index.collectedItem(declared.item);
    body[name] = seal(
      parsed.output,
      Object.freeze({
        class: base.class,
        owner: base.owner,
        subjects,
        categories: [declared.item],
        purposes: base.purposes,
        sources: [source.id],
        lineage: [],
      }),
    );
  }
  return body;
}
