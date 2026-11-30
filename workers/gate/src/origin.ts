/**
 * Requests to the app behind the middleware: the forwarded request, and the documents the app
 * serves for the middleware (protocol §12).
 */
import type { Runtime } from "./runtime.ts";

/** The URL at the origin for a path (with query) of the site. */
export function originUrl(runtime: Pick<Runtime, "config">, pathAndQuery: string): string {
  return `${runtime.config.origin ?? runtime.config.siteOrigin}${pathAndQuery}`;
}

/** Fetches one of the app's own documents, without cookies, without following redirects. */
export async function fetchFromOrigin(
  runtime: Pick<Runtime, "config">,
  path: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(originUrl(runtime, path), { headers, redirect: "manual" });
}

/** Thrown when the app answers one of its documents with an unexpected status. */
export class OriginError extends Error {
  override readonly name = "OriginError";
  readonly code: string;
  constructor(code: string) {
    super(`The origin answered: ${code}`);
    this.code = code;
  }
}

/** Reads a response body as text, up to `limit` characters; throws {@link OriginError} beyond. */
export async function readLimited(response: Response, limit: number): Promise<string> {
  const text = await response.text();
  if (text.length > limit) throw new OriginError("too_large");
  return text;
}
