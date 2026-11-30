/**
 * The middleware's own paths (protocol §12, "Names"). It answers them itself and never forwards
 * them. The three documents the app serves under the same prefix are passed on without cookies set.
 */
import { APP_WELL_KNOWN, GATE_WELL_KNOWN, WELL_KNOWN_PREFIX } from "@consentedge/schema";
import { passThrough } from "../forward.ts";
import { refuse } from "../http.ts";
import { GATE_JS } from "../pages/assets.generated.ts";
import type { Runtime } from "../runtime.ts";
import { consentRoute } from "./consent.ts";
import { mergeRoute } from "./merge.ts";
import { pokeRoute } from "./poke.ts";
import { policyRoute } from "./policy.ts";
import { cspReportRoute, pageReportRoute } from "./reports.ts";

function keySet(runtime: Runtime): Response {
  return new Response(JSON.stringify(runtime.keys.jwks), {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=300" },
  });
}

function pageScript(): Response {
  return new Response(GATE_JS, {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
    },
  });
}

/**
 * Answers a path under the reserved prefix; `undefined` for every other path. A path under the
 * prefix that nobody serves is not found, and is not forwarded.
 */
export async function ownRoute(runtime: Runtime, request: Request): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (!path.startsWith(WELL_KNOWN_PREFIX)) return undefined;
  switch (path) {
    case GATE_WELL_KNOWN.jwks:
      return keySet(runtime);
    case GATE_WELL_KNOWN.script:
      return pageScript();
    case GATE_WELL_KNOWN.consent:
      return consentRoute(runtime, request);
    case GATE_WELL_KNOWN.policy:
      return policyRoute(runtime, request);
    case GATE_WELL_KNOWN.merge:
      return mergeRoute(runtime, request);
    case GATE_WELL_KNOWN.cspReport:
      return cspReportRoute(runtime, request);
    case GATE_WELL_KNOWN.report:
      return pageReportRoute(runtime, request);
    case GATE_WELL_KNOWN.poke:
      return pokeRoute(runtime, request);
    case APP_WELL_KNOWN.privacy:
    case APP_WELL_KNOWN.routeMap:
    case APP_WELL_KNOWN.identity:
      return passThrough(runtime, request);
    default:
      return refuse("not_found");
  }
}
