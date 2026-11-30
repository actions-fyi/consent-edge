/**
 * Requests to core (protocol §10, §11): every one carries a gate token and the protocol header.
 * Only code that runs after the response, or the bounded first fetch of the policy, calls this.
 */
import { PROTOCOL_HEADER, PROTOCOL_VERSION, signGateToken } from "@consentedge/schema";
import type { Runtime } from "./runtime.ts";

/** Lifetime of a gate token, in seconds. One token is made per request to core. */
const GATE_TOKEN_SECONDS = 60;

/** What {@link callCore} needs of an invocation. */
export type CoreCaller = Pick<Runtime, "config" | "keys">;

/** Calls core at a path of `ROUTES` (built with `buildPath`), with a JSON body if one is given. */
export async function callCore(
  runtime: CoreCaller,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<Response> {
  const now = Math.floor(Date.now() / 1000);
  const token = await signGateToken(
    {
      iss: runtime.config.app,
      aud: runtime.config.coreOrigin,
      iat: now,
      exp: now + GATE_TOKEN_SECONDS,
      jti: crypto.randomUUID(),
    },
    runtime.keys.signer,
  );
  return fetch(`${runtime.config.coreUrl}${path}`, {
    method,
    redirect: "manual",
    headers: {
      authorization: `Bearer ${token}`,
      [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** Thrown when core answers with a status the caller cannot use. `code` is safe to log. */
export class CoreError extends Error {
  override readonly name = "CoreError";
  readonly status: number;
  readonly code: string;
  constructor(status: number) {
    super(`Core answered with status ${status}`);
    this.status = status;
    this.code = `status_${status}`;
  }
  /** True when sending the same request again later can succeed. */
  get retryable(): boolean {
    return this.status >= 500 || this.status === 429 || this.status === 408;
  }
}
