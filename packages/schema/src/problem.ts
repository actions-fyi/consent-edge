/**
 * Errors as `application/problem+json`, RFC 9457 (protocol §1).
 */
import * as v from "valibot";

/** Media type of error responses (protocol §1). */
export const PROBLEM_CONTENT_TYPE = "application/problem+json";

/** Problem codes shared by core and its clients. The `type` member is `urn:consentedge:problem:<code>`. */
export const PROBLEM_CODES = [
  "invalid_request",
  "unsupported_protocol_version",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "invalid_event",
  "invalid_manifest",
  "tier_too_low",
  "invalid_transition",
  "rate_limited",
  "internal",
] as const;

/** One of {@link PROBLEM_CODES}. */
export type ProblemCode = (typeof PROBLEM_CODES)[number];

const PROBLEM_TYPE_PREFIX = "urn:consentedge:problem:";

/** Default HTTP status and title of each problem code. */
export const PROBLEM_DEFAULTS: Readonly<Record<ProblemCode, { status: number; title: string }>> = {
  invalid_request: { status: 400, title: "Invalid request" },
  unsupported_protocol_version: { status: 400, title: "Unsupported protocol version" },
  unauthorized: { status: 401, title: "Authentication required" },
  forbidden: { status: 403, title: "Not permitted" },
  not_found: { status: 404, title: "Not found" },
  conflict: { status: 409, title: "Conflict" },
  invalid_event: { status: 422, title: "Invalid event" },
  invalid_manifest: { status: 422, title: "Invalid manifest" },
  tier_too_low: { status: 422, title: "Declared tier is below the minimum" },
  invalid_transition: { status: 409, title: "Lifecycle transition not allowed" },
  rate_limited: { status: 429, title: "Too many requests" },
  internal: { status: 500, title: "Internal error" },
};

/** Valibot schema for an RFC 9457 problem object. Extension members are kept. */
export const ProblemSchema = v.looseObject({
  type: v.string(),
  title: v.string(),
  status: v.pipe(v.number(), v.integer(), v.minValue(100), v.maxValue(599)),
  detail: v.exactOptional(v.string()),
  instance: v.exactOptional(v.string()),
});

/** An RFC 9457 problem object. Further members are extensions. */
export interface Problem {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  [extension: string]: unknown;
}

/** The `type` URI of a problem code. */
export function problemType(code: ProblemCode): string {
  return `${PROBLEM_TYPE_PREFIX}${code}`;
}

/** The problem code of a `type` URI, or `undefined` if it is not one of {@link PROBLEM_CODES}. */
export function problemCode(problemOrType: Problem | string): ProblemCode | undefined {
  const type = typeof problemOrType === "string" ? problemOrType : problemOrType.type;
  if (!type.startsWith(PROBLEM_TYPE_PREFIX)) return undefined;
  const code = type.slice(PROBLEM_TYPE_PREFIX.length);
  return (PROBLEM_CODES as readonly string[]).includes(code) ? (code as ProblemCode) : undefined;
}

/** Optional members of a problem built with {@link problem}. */
export interface ProblemOptions {
  /** Overrides the code's default status. */
  status?: number;
  /** Overrides the code's default title. */
  title?: string;
  /** Explanation specific to this occurrence. Must not contain personal data. */
  detail?: string;
  /** URI reference identifying this occurrence. */
  instance?: string;
  /** Extension members, e.g. `issues` for validation errors. */
  extensions?: Record<string, unknown>;
}

/**
 * Builds an RFC 9457 problem object for one of the shared codes (protocol §1).
 */
export function problem(code: ProblemCode, options: ProblemOptions = {}): Problem {
  const defaults = PROBLEM_DEFAULTS[code];
  return {
    ...options.extensions,
    type: problemType(code),
    title: options.title ?? defaults.title,
    status: options.status ?? defaults.status,
    ...(options.detail === undefined ? {} : { detail: options.detail }),
    ...(options.instance === undefined ? {} : { instance: options.instance }),
  };
}

/** True when the value has the shape of an RFC 9457 problem object. */
export function isProblem(value: unknown): value is Problem {
  return v.is(ProblemSchema, value);
}

/**
 * A Valibot message without the value it quotes. The default messages end in "but received
 * <value>" or ": Received <value>"; that part is cut off, so that an error never repeats what was
 * sent (no free text or personal data in errors).
 */
export function withoutReceived(message: string): string {
  return message.replace(/(?: but received|: Received) [\s\S]*$/, "");
}
