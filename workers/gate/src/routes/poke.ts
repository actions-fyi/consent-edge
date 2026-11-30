/**
 * The poke path (protocol §11, "Webhooks"; §12): core tells the middleware that records of
 * subjects changed without the middleware, for example a withdrawal in the privacy portal. The
 * middleware fetches the state of each signed-in party named and keeps it as core's own, so the
 * change counts from the party's next request and not only at the next renewal.
 */
import {
  AuthError,
  fetchJwks,
  GATE_WELL_KNOWN,
  isSupportedProtocol,
  JWKS_PATH,
  PROTOCOL_HEADER,
  SIGNATURE_HEADER,
  subjectKind,
  SyncPokeWebhookSchema,
  verifySignedRequest,
  type Jwks,
} from "@consentedge/schema";
import * as v from "valibot";
import { cached, invalidate } from "../cache.ts";
import { readBody, refuse } from "../http.ts";
import { errorCode, log } from "../log.ts";
import { renewPartyState } from "../party.ts";
import type { Runtime } from "../runtime.ts";

/** The longest poke the middleware reads, in characters. */
const MAX_POKE_LENGTH = 100_000;
/** The most subjects of one poke the middleware renews. A longer list is cut, not refused. */
const MAX_POKE_SUBJECTS = 50;

function loadCoreKeys(runtime: Runtime): Promise<Jwks> {
  return fetchJwks(`${runtime.config.coreUrl}${JWKS_PATH}`, (url, init) =>
    fetch(url, { ...init, redirect: "manual" }),
  );
}

/**
 * Answers the poke path. The request is one core signed (protocol §10): for this site's app,
 * for exactly this URL and body. A poke only makes the middleware ask core again, so a repeated
 * one changes nothing and its ID need not be remembered.
 */
export async function pokeRoute(runtime: Runtime, request: Request): Promise<Response> {
  if (request.method !== "POST") return refuse("invalid_request", "Expected POST");
  if (!isSupportedProtocol(request.headers.get(PROTOCOL_HEADER))) {
    return refuse("unsupported_protocol_version");
  }
  const body = await readBody(request, MAX_POKE_LENGTH);
  if (body === undefined) return refuse("invalid_request", "The body is too long");
  const keys = await cached(runtime, "core-keys", () => loadCoreKeys(runtime));
  try {
    await verifySignedRequest(
      {
        method: "POST",
        url: `${runtime.config.siteOrigin}${GATE_WELL_KNOWN.poke}`,
        body,
        signature: request.headers.get(SIGNATURE_HEADER),
      },
      keys ?? { keys: [] },
      { issuer: runtime.config.coreOrigin, audience: runtime.config.app, now: runtime.now },
    );
  } catch (error) {
    // Core may have a new key: its key set is fetched again after the response.
    if (error instanceof AuthError && error.code === "unknown_key") {
      invalidate(runtime, "core-keys", () => loadCoreKeys(runtime));
    }
    return refuse("unauthorized");
  }
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return refuse("invalid_request", "Expected a JSON body");
  }
  const poke = v.safeParse(SyncPokeWebhookSchema, json);
  if (!poke.success) return refuse("invalid_request", "Expected a sync.poke webhook");
  // A visitor's state lives in its cookie, and core records nothing for a visitor by itself.
  const parties = [...new Set(poke.output.subjects)]
    .filter((subject) => {
      const kind = subjectKind(subject);
      return kind === "person" || kind === "organisation";
    })
    .slice(0, MAX_POKE_SUBJECTS);
  try {
    for (const subject of parties) {
      await renewPartyState(runtime, subject, { authoritative: true });
    }
  } catch (error) {
    log("poke_not_applied", { code: errorCode(error) });
    // Core tries again later.
    return new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
  }
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
