/**
 * Reading and validating request input with Valibot.
 */
import type { Context } from "hono";
import * as v from "valibot";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "./problem.ts";

/** One validation failure, without the offending value. */
export interface InputIssue {
  /** Dotted path of the member, e.g. `events.3.context`. */
  path: string;
  message: string;
}

/**
 * A Valibot message without the value it quotes. The default messages end in "but received
 * <value>" or ": Received <value>"; that part is cut off.
 */
export function withoutReceived(message: string): string {
  return message.replace(/(?: but received|: Received) [\s\S]*$/, "");
}

/**
 * Valibot issues as path and message, without what was received, so a response never repeats
 * what was sent.
 */
export function inputIssues(issues: readonly v.BaseIssue<unknown>[]): InputIssue[] {
  return issues.slice(0, 50).map((issue) => ({
    path: v.getDotPath(issue) ?? "",
    message: withoutReceived(issue.message),
  }));
}

/** Largest request body core reads, in characters. A full batch of events is well below it. */
export const MAX_BODY_LENGTH = 2_000_000;

/**
 * The request body as JSON. Answers `invalid_request` if it is not JSON, with status 413 if it is
 * longer than {@link MAX_BODY_LENGTH}.
 */
export async function jsonBody(c: Context<CoreEnv>): Promise<unknown> {
  const text = await c.req.text();
  if (text.length > MAX_BODY_LENGTH) {
    throw new HttpProblem("invalid_request", { status: 413, detail: "The body is too large." });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpProblem("invalid_request", { detail: "The body is not JSON." });
  }
}

/** Parses a value with a schema. Answers `invalid_request` with the issues if it does not fit. */
export function parseInput<S extends v.GenericSchema>(
  schema: S,
  input: unknown,
  what: string,
): v.InferOutput<S> {
  const result = v.safeParse(schema, input);
  if (result.success) return result.output;
  throw new HttpProblem("invalid_request", {
    detail: `The ${what} is not valid.`,
    extensions: { issues: inputIssues(result.issues) },
  });
}
