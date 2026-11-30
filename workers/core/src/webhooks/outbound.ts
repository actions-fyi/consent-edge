/**
 * Signed requests from core to an app (protocol §10: the request is signed by core, and the
 * app verifies it against core's key set).
 */
import {
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  SIGNATURE_HEADER,
  signRequest,
} from "@consentedge/schema";
import type { Route } from "@consentedge/schema";
import { signingKey } from "../auth/signing-key.ts";
import type { Deps } from "../env.ts";
import type { AppRecord } from "../store/index.ts";

/** What a signed call needs from its surroundings. */
export interface OutboundContext {
  env: Pick<Env, "SIGNING_KEY">;
  deps: Pick<Deps, "send" | "now">;
  /** Core's origin: the issuer of the signature, where the app finds core's keys. */
  origin: string;
}

/** The URL of one of the app's endpoints: its base URL with the route's path appended. */
export function appUrl(app: AppRecord, path: string): string | null {
  if (app.baseUrl === null) return null;
  return `${app.baseUrl.replace(/\/+$/, "")}${path}`;
}

/**
 * Sends a signed request to an app's endpoint and returns the response. The signature binds
 * method, URL and body and names the app as audience. Returns null when the app declared no base
 * URL. Network failures throw.
 */
export async function callApp(
  context: OutboundContext,
  app: AppRecord,
  route: Pick<Route, "method">,
  path: string,
  body?: unknown,
): Promise<Response | null> {
  const url = appUrl(app, path);
  if (url === null) return null;
  const text = body === undefined ? undefined : JSON.stringify(body);
  const key = await signingKey(context.env);
  const signature = await signRequest(
    { method: route.method, url, body: text },
    {
      privateKey: key.privateKey,
      kid: key.kid,
      issuer: context.origin,
      audience: app.id,
      now: context.deps.now(),
    },
  );
  const headers: Record<string, string> = {
    accept: "application/json",
    [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
    [SIGNATURE_HEADER]: signature,
  };
  if (text !== undefined) headers["content-type"] = "application/json";
  return context.deps.send(
    new Request(url, {
      method: route.method,
      headers,
      ...(text === undefined ? {} : { body: text }),
    }),
  );
}
