/**
 * The decisions of one request (protocol §8, §12): the visitor's jurisdiction, the Global
 * Privacy Control signal, what the party is entitled to, and whether it must be asked.
 */
import {
  cookieDecision,
  decideAll,
  declarationsForRequest,
  entitled,
  entitledAnywhere,
  gpcRefused,
  gpcSignal,
  promptDecision,
  resolveJurisdiction,
  routeAction,
  routeWithinZones,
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
  /**
   * The path the decisions are for (protocol §8, "Zones"): the request's, or for the consent
   * page the one the party came from. `undefined` when the question is about the site as a
   * whole, as on the policy page: zones then limit nothing.
   */
  path: string | undefined;
  /** The declarations the party is entitled to on the path, sorted. */
  entitled: DeclarationId[];
  /**
   * The declarations the party is entitled to with zones left aside, sorted
   * (`entitledAnywhere`). It tells `outside_zone` from `blocked`, and says what is not expired.
   */
  elsewhere: DeclarationId[];
  /** The unanswered optional declarations the consent page would offer for the path, sorted. */
  offer: DeclarationId[];
  /** The required declarations of a zone the page would present without a box, sorted. */
  required: DeclarationId[];
  /** `offer` and `required` together, sorted: the `presented` of the consent record. */
  present: DeclarationId[];
  /** The declarations of `present` that have zones: asked at the entry of the zone. Sorted. */
  entry: DeclarationId[];
  /** True when the party must be asked at this visit (protocol §8, "Prompting"). */
  ask: boolean;
  /**
   * True when the party has answered the policy version in force. Its consent page then shows
   * only what it presents, not the whole policy again.
   */
  answeredVersion: boolean;
  /**
   * The declarations the signal refuses that this party could switch on itself: what the consent
   * page would offer without the signal, and the signal refuses. Sorted.
   */
  overridable: DeclarationId[];
  /**
   * The declarations the party can switch on itself, on a consent page that offers exactly one
   * (`switch=<declaration>`): every optional declaration it could consent to that is not
   * allowed now. That covers what it declined or withdrew, and what the signal refuses. Sorted.
   */
  switchable: DeclarationId[];
}

/**
 * Decides everything that does not depend on the route, for one path (protocol §8). A signed-in
 * party whose state is not held yet is entitled to nothing optional and is not asked; a member
 * who may not consent for its organisation is never asked.
 *
 * `path` is the request's path, or for the consent page the path the party came from. With
 * `undefined` the decisions are about the site as a whole.
 */
export function decide(
  request: Request,
  bundle: PolicyBundle | null,
  party: Party | null,
  rules: readonly RegionRule[],
  path: string | undefined,
): Decisions {
  const jurisdiction = jurisdictionOf(request, rules);
  const gpc = gpcSignal(request.headers);
  const declarations = bundle?.declarations ?? [];
  const state = party?.state ?? null;
  const grants = state?.grants ?? {};
  // What was presented counts only for the version the state was computed against.
  const presented =
    bundle && state && state.policyVersion === bundle.version.number ? state.presented : [];
  const refused = gpcRefused({
    signal: gpc,
    jurisdiction,
    declarations,
    categories: bundle?.policy.categories ?? [],
    grants,
  });
  const context: EntitlementContext = {
    declarations,
    party: party ? { kind: party.kind, grants, presented } : null,
    jurisdiction,
    refused,
    path,
  };
  const decisions = decideAll(context);
  const stateKnown = party === null || party.state !== null;
  const question = {
    declarations,
    kind: party?.kind ?? ("device" as const),
    jurisdiction,
    mayConsent: party?.mayConsent ?? true,
  };
  const prompt = bundle
    ? promptDecision({
        ...question,
        policyVersion: bundle.version.number,
        state,
        refused,
        path,
      })
    : undefined;
  const canAsk = prompt !== undefined && stateKnown && prompt.reason !== "not_authorised";
  // The same question for the whole site, of a party that never answered and without the
  // signal, says what the party could consent to at all.
  const possible =
    bundle && canAsk
      ? promptDecision({
          ...question,
          policyVersion: bundle.version.number,
          state: null,
          refused: [],
        }).offer
      : [];
  const allowed = (id: DeclarationId): boolean =>
    Object.hasOwn(grants, id) && grants[id]?.state === "granted" && !refused.includes(id);
  return {
    jurisdiction,
    gpc,
    declarations,
    refused,
    context,
    decisions,
    path,
    entitled: decisions.filter((decision) => decision.entitled).map((d) => d.declaration),
    elsewhere: entitledAnywhere(context),
    offer: canAsk ? prompt.offer : [],
    required: canAsk ? prompt.required : [],
    present: canAsk ? prompt.present : [],
    entry: canAsk ? prompt.entry : [],
    ask: canAsk && prompt.needed,
    answeredVersion:
      bundle !== null && state !== null && state.answered?.version === bundle.version.number,
    overridable: possible.filter((id) => refused.includes(id)),
    switchable: possible.filter((id) => !allowed(id)),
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
   * The declarations the route can reach whose zones do not cover the route (protocol §13,
   * "Zones"), sorted: code of a zoned declaration may run only on routes inside its zones.
   */
  outsideZone: DeclarationId[];
  /**
   * How findings and drift reports name the place: the route pattern if the map has the route,
   * otherwise the path without query.
   */
  where: string;
}

/** Whether a route pattern lies inside a list of zones, by both. The check is not cheap. */
const withinZones = new Map<string, boolean>();
/** Most answers the isolate remembers. */
const MAX_REMEMBERED_ZONE_CHECKS = 2000;

function routeOutsideZones(
  route: MappedRoute,
  declarations: readonly DeclarationSnapshot[],
): DeclarationId[] {
  const outside: DeclarationId[] = [];
  for (const id of route.declarations) {
    const zones = declarations.find((declaration) => declaration.id === id)?.zones ?? [];
    if (zones.length === 0) continue;
    const key = `${route.path}\n${zones.join(",")}`;
    let within = withinZones.get(key);
    if (within === undefined) {
      within = routeWithinZones(route.path, zones);
      if (withinZones.size >= MAX_REMEMBERED_ZONE_CHECKS) withinZones.clear();
      withinZones.set(key, within);
    }
    if (!within) outside.push(id);
  }
  return outside.toSorted();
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
    // Only what the party must be asked for at this visit can interrupt a page. Inside a zone
    // the declarations of the zone that are not answered do, whatever the route reaches.
    action: routeAction(
      kind,
      perRoute,
      decisions.ask ? decisions.present : [],
      decisions.ask ? decisions.entry : [],
    ),
    outsideZone: found ? routeOutsideZones(found.route, decisions.declarations) : [],
    where: found?.route.path ?? path,
  };
}

/**
 * The request's cookies a party may send to the app, and the ones the middleware removes. A
 * cookie of a declaration with zones is kept from the app outside them (`outside_zone`).
 */
export function splitCookies(
  cookies: readonly RequestCookie[],
  declarations: readonly DeclarationSnapshot[],
  entitledIds: readonly DeclarationId[],
  elsewhere: readonly DeclarationId[],
): {
  kept: RequestCookie[];
  removed: { cookie: RequestCookie; decision: ReturnType<typeof cookieDecision> }[];
} {
  const kept: RequestCookie[] = [];
  const removed: { cookie: RequestCookie; decision: ReturnType<typeof cookieDecision> }[] = [];
  for (const cookie of cookies) {
    const decision = cookieDecision(cookie.name, declarations, entitledIds, elsewhere);
    if (decision.decision === "own" || decision.decision === "allowed") kept.push(cookie);
    else removed.push({ cookie, decision });
  }
  return { kept, removed };
}
