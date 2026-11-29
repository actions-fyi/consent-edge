/**
 * The problem documents authentication answers with.
 */
import { AuthError } from "@consentedge/schema";
import { HttpProblem } from "../http/problem.ts";

/** A 401 whose `code` member says why. The token is never echoed. */
export function unauthorized(code: string, detail: string): HttpProblem {
  return new HttpProblem(
    "unauthorized",
    { detail, extensions: { code } },
    { "www-authenticate": 'Bearer realm="consentedge"' },
  );
}

/** A 403 whose `code` member says why. */
export function forbidden(code: string, detail: string): HttpProblem {
  return new HttpProblem("forbidden", { detail, extensions: { code } });
}

/** Runs a verification and turns an `AuthError` into a 401 with its code. */
export async function verified<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AuthError) throw unauthorized(error.code, error.message);
    throw error;
  }
}
