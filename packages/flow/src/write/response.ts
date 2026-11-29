/**
 * The response to the user as a sink: it may carry the requesting subject's own data, and data
 * that is public.
 */
import type { SubjectId } from "@consentedge/schema";
import { FlowError } from "../errors.ts";
import { isCohort } from "../label.ts";
import { reveal, type AnyLabelled } from "../labelled.ts";

/**
 * Framework-internal: a JSON response carrying a labelled value. Refused unless the value is
 * class `public`, or every subject of its label is the requesting subject.
 */
export function respond(value: AnyLabelled, subject: SubjectId, status = 200): Response {
  const { label } = value;
  const own =
    !isCohort(label.subjects) &&
    label.subjects.length > 0 &&
    label.subjects.every((labelled) => labelled === subject);
  if (label.class !== "public" && !own) {
    throw new FlowError("not_own_data", "A response may carry only the requesting subject's data");
  }
  return Response.json(reveal(value), { status });
}
