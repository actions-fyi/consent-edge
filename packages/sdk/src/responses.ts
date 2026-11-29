/**
 * Responses in the protocol's form (protocol §1): the protocol header on everything, errors as
 * `application/problem+json`.
 */
import {
  problem,
  PROBLEM_CONTENT_TYPE,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  type ProblemCode,
} from "@consentedge/schema";

/** The header every response carries. */
export const PROTOCOL_HEADERS: Readonly<Record<string, string>> = {
  [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
};

/** A JSON response with the protocol header. */
export function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return Response.json(body, { status, headers: { ...PROTOCOL_HEADERS, ...headers } });
}

/** An `application/problem+json` response with the protocol header. */
export function problemResponse(code: ProblemCode, extensions?: Record<string, unknown>): Response {
  const body = problem(code, extensions ? { extensions } : {});
  return new Response(JSON.stringify(body), {
    status: body.status,
    headers: { ...PROTOCOL_HEADERS, "content-type": PROBLEM_CONTENT_TYPE },
  });
}
