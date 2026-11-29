/**
 * Errors over HTTP: RFC 9457 problem documents (protocol §1).
 */
import {
  problem,
  PROBLEM_CONTENT_TYPE,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
} from "@consentedge/schema";
import type { Problem, ProblemCode, ProblemOptions } from "@consentedge/schema";

/** Thrown anywhere below the app to answer with a problem document. */
export class HttpProblem extends Error {
  override readonly name = "HttpProblem";
  readonly problem: Problem;
  /** Extra response headers, e.g. `WWW-Authenticate`. */
  readonly headers: Record<string, string>;

  constructor(
    code: ProblemCode,
    options: ProblemOptions = {},
    headers: Record<string, string> = {},
  ) {
    const body = problem(code, options);
    super(body.detail ?? body.title);
    this.problem = body;
    this.headers = headers;
  }
}

/** The response for a problem document, with the protocol header. */
export function problemResponse(body: Problem, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: body.status,
    headers: {
      ...headers,
      "content-type": PROBLEM_CONTENT_TYPE,
      [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
    },
  });
}
