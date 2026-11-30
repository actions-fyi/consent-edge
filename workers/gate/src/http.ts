/** Small helpers for the responses the middleware makes itself. */
import { PROBLEM_CONTENT_TYPE, problem, type Problem, type ProblemCode } from "@consentedge/schema";

/** A problem document as a response (protocol §1). It is never cached. */
export function problemResponse(body: Problem): Response {
  return new Response(JSON.stringify(body), {
    status: body.status,
    headers: { "content-type": PROBLEM_CONTENT_TYPE, "cache-control": "no-store" },
  });
}

/** A problem response for a code, with an optional detail and extension members. */
export function refuse(
  code: ProblemCode,
  detail?: string,
  extensions?: Record<string, unknown>,
): Response {
  return problemResponse(
    problem(code, {
      ...(detail === undefined ? {} : { detail }),
      ...(extensions === undefined ? {} : { extensions }),
    }),
  );
}

/** A redirect to a path of this site that is never cached. */
export function redirect(location: string, status: 302 | 303 = 303): Response {
  return new Response(null, { status, headers: { location, "cache-control": "no-store" } });
}

/** A JSON response that is never cached. */
export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

/** Adds `Set-Cookie` values to a response the middleware made. */
export function withCookies(response: Response, cookies: readonly string[]): Response {
  for (const cookie of cookies) response.headers.append("set-cookie", cookie);
  return response;
}

/** Reads a request body as text, or `undefined` when it is longer than `limit` characters. */
export async function readBody(request: Request, limit: number): Promise<string | undefined> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > limit * 4) return undefined;
  const text = await request.text();
  return text.length > limit ? undefined : text;
}

/**
 * The answer when a choice could not be put on its way to core: status 503, and nothing is set.
 * The party chooses again.
 */
export function notRecorded(): Response {
  return problemResponse(
    problem("internal", {
      status: 503,
      title: "The choice could not be recorded",
      detail: "The choice was not recorded and has no effect. Try again.",
    }),
  );
}
