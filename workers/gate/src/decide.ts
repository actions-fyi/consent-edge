/**
 * The decisions of one request (protocol §8, §12): the visitor's jurisdiction, the Global
 * Privacy Control signal, what the party is entitled to, and whether it must be asked.
 */
import {
  cookieDecision,
  decideAll,
  declarationsForRequest,
  entitled,
  gpcRefused,
  gpcSignal,
  promptDecision,
  resolveJurisdiction,
  routeAction,
  type ClientRequestKind,
  type ConsentState,
  type DeclarationId,
  type DeclarationSnapshot,
  type EntitlementContext,
  type EntitlementDecision,
  type Jurisdiction,
  type MappedRoute,
  type RegionRule,
  type RouteAction,
  type RouteMap,
} from "@consentedge/schema";
import type { RequestCookie } from "./cookies.ts";
import type { Party } from "./party.ts";
import type { PolicyBundle } from "./sources.ts";

/**
 * The visitor's jurisdiction, from Cloudflare's location data of the request and the regional
 * rules chosen for the site (protocol §8).
 */
export function jurisdictionOf(request: Request, rules: readonly RegionRule[]): Jurisdiction {
  const cf = (request as { cf?: { country?: unknown; regionCode?: unknown } }).cf;
  return resolveJurisdiction(
    {
      country: typeof cf?.country === "string" ? cf.country : null,
      region: typeof cf?.regionCode === "string" ? cf.regionCode : null,
    },
    rules,
  );
}

/**
 * A consent state as it reads against the policy version in force: a grant for another revision
 * of a declaration reads `outdated`. A state in a cookie was computed when it was written, and
 * the declaration may have a new revision since.
 */
export function alignState(
  state: ConsentState,
  declarations: readonly Pick<DeclarationSnapshot, "id" | "revision">[],
): ConsentState {
  const revisions = new Map(
    declarations.map((declaration) => [declaration.id, declaration.revision]),
  );
  const grants: ConsentState["grants"] = {};
  for (const [id, grant] of Object.entries(state.grants)) {
    const revision = revisions.get(id);
    grants[id] =
      grant.state === "granted" && revision !== undefined && grant.revision !== revision
        ? { ...grant, state: "outdated" }
        : grant;
  }
  return { ...state, grants };
}

/** What a party is entitled to and whether it is asked. */
export interface Decisions {
  jurisdiction: Jurisdiction;
  /** True when the request carried `Sec-GPC: 1`. */
  gpc: boolean;
  /** The declarations to decide with; empty when no policy version is in force. */
  declarations: readonly DeclarationSnapshot[];
  /** The declarations Global Privacy Control refuses for this request. */
  refused: DeclarationId[];
  context: EntitlementContext;
  /** One decision per declaration of the version in force, sorted by ID. */
  decisions: EntitlementDecision[];
  /** The declarations the party is entitled to, sorted. */
  entitled: DeclarationId[];
  /** What the consent page would offer this party now, sorted. */
  offer: DeclarationId[];
  /** True when the party must be asked at this visit (protocol §8, "Prompting"). */
  ask: boolean;
  /**
   * The declarations the signal refuses that this party could switch on itself: what the consent
   * page would offer without the signal, and the signal refuses. Sorted.
   */
  overridable: DeclarationId[];
}

/**
 * Decides everything that does not depend on the route. A signed-in party whose state is not
 * held yet is entitled to nothing optional and is not asked; a member who may not consent for
 * its organisation is never asked.
 */
export function decide(
  request: Request,
  bundle: PolicyBundle | null,
  party: Party | null,
  rules: readonly RegionRule[],
): Decisions {
  const jurisdiction = jurisdictionOf(request, rules);
  const gpc = gpcSignal(request.headers);
  const declarations = bundle?.declarations ?? [];
  const grants = party?.state?.grants ?? {};
  const refused = gpcRefused({
    signal: gpc,
    jurisdiction,
    declarations,
    categories: bundle?.policy.categories ?? [],
    grants,
  });
  const context: EntitlementContext = {
    declarations,
    party: party ? { kind: party.kind, grants } : null,
    jurisdiction,
    refused,
  };
  const decisions = decideAll(context);
  const stateKnown = party === null || party.state !== null;
  const prompt = bundle
    ? promptDecision({
        declarations,
        policyVersion: bundle.version.number,
        kind: party?.kind ?? "device",
        state: party?.state ?? null,
        jurisdiction,
        refused,
        mayConsent: party?.mayConsent ?? true,
      })
    : undefined;
  const canAsk = prompt !== undefined && stateKnown && prompt.reason !== "not_authorised";
  // The same question without the signal says what the party could consent to in spite of it.
  const unrefused =
    bundle && canAsk && refused.length > 0
      ? promptDecision({
          declarations,
          policyVersion: bundle.version.number,
          kind: party?.kind ?? "device",
          state: party?.state ?? null,
          jurisdiction,
          refused: [],
          mayConsent: party?.mayConsent ?? true,
        }).offer
      : [];
  return {
    jurisdiction,
    gpc,
    declarations,
    refused,
    context,
    decisions,
    entitled: decisions.filter((decision) => decision.entitled).map((d) => d.declaration),
    offer: canAsk ? prompt.offer : [],
    ask: canAsk && prompt.needed,
    overridable: unrefused.filter((id) => refused.includes(id)),
  };
}

/** What the middleware does with one request, and the route it matched. */
export interface RouteDecision {
  /** The route of the map; `undefined` when the map does not know the request. */
  route: MappedRoute | undefined;
  /** The declarations the route can reach. */
  reachable: DeclarationId[];
  action: RouteAction;
  /**
   * How findings and drift reports name the place: the route pattern if the map has the route,
   * otherwise the path without query.
   */
  where: string;
}

/**
 * Validation before forwarding (protocol §12): looks the request up in the route map, decides
 * the declarations the route can reach and says what to do.
 */
export function decideRoute(
  decisions: Decisions,
  routeMap: RouteMap | null,
  kind: ClientRequestKind,
  method: string,
  path: string,
): RouteDecision {
  const found = routeMap ? declarationsForRequest(routeMap, method, path) : undefined;
  const reachable = found?.declarations ?? [];
  const perRoute = reachable.map((declaration) => entitled({ ...decisions.context, declaration }));
  return {
    route: found?.route,
    reachable,
    // Only what the party must be asked for at this visit can interrupt a page.
    action: routeAction(kind, perRoute, decisions.ask ? decisions.offer : []),
    where: found?.route.path ?? path,
  };
}

/** The request's cookies a party may send to the app, and the ones the middleware removes. */
export function splitCookies(
  cookies: readonly RequestCookie[],
  declarations: readonly DeclarationSnapshot[],
  entitledIds: readonly DeclarationId[],
): {
  kept: RequestCookie[];
  removed: { cookie: RequestCookie; decision: ReturnType<typeof cookieDecision> }[];
} {
  const kept: RequestCookie[] = [];
  const removed: { cookie: RequestCookie; decision: ReturnType<typeof cookieDecision> }[] = [];
  for (const cookie of cookies) {
    const decision = cookieDecision(cookie.name, declarations, entitledIds);
    if (decision.decision === "own" || decision.decision === "allowed") kept.push(cookie);
    else removed.push({ cookie, decision });
  }
  return { kept, removed };
}
