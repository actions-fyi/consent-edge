/**
 * The app's error and not-found handlers: every error leaves as a problem document.
 */
import { problem } from "@consentedge/schema";
import type { ErrorHandler, NotFoundHandler } from "hono";
import type { CoreEnv } from "../env.ts";
import { StoreBusyError } from "../store/index.ts";
import { HttpProblem, problemResponse } from "./problem.ts";

/**
 * Turns a thrown value into a problem response. Anything that is not an {@link HttpProblem}
 * becomes `internal` without detail: error messages may quote data, and nothing is logged.
 */
export const onError: ErrorHandler<CoreEnv> = (error) => {
  if (error instanceof HttpProblem) return problemResponse(error.problem, error.headers);
  if (error instanceof StoreBusyError) {
    // Nothing was written and the request is idempotent: the client tries again.
    return problemResponse(problem("rate_limited", { detail: "The log is busy. Try again." }), {
      "retry-after": "1",
    });
  }
  return problemResponse(problem("internal"));
};

/** Answers unknown paths and methods. */
export const notFound: NotFoundHandler<CoreEnv> = () => problemResponse(problem("not_found"));
