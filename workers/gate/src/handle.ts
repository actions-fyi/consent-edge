/**
 * The request path (protocol §12, "Validation before forwarding"): establish the party, decide
 * the declarations of the requested route, and refuse, ask or forward.
 */
import {
  APP_WELL_KNOWN,
  clientRequestKind,
  consentRequiredProblem,
  declarationNotOfferedProblem,
  GATE_WELL_KNOWN,
  toTimestamp,
  type ClientRequestKind,
} from "@consentedge/schema";
import { decideRoute } from "./decide.ts";
import { forward } from "./forward.ts";
import { problemResponse, redirect, withCookies } from "./http.ts";
import { errorCode, log } from "./log.ts";
import { writeMergeState } from "./merge-state.ts";
import { enqueue } from "./outbox.ts";
import { flushReports, noteDrift } from "./reports.ts";
import { finishResponse } from "./response.ts";
import type { Runtime } from "./runtime.ts";
import { consentPath, openSession, withReturn, type Session } from "./session.ts";
import { observePolicy, routeMapOfApp } from "./sources.ts";

/**
 * Begins the identity merge of a session that has one to make and has not asked core yet: after
 * the response. Returns the merge prompt when core answered that the user must be asked.
 */
function mergeStep(session: Session, kind: ClientRequestKind, returnTo: string): Response | null {
  const { runtime, identity, merge } = session;
  const { party, visitor } = identity;
  if (!merge || !party || !visitor) return null;
  if (!merge.state) {
    const begin = async (): Promise<void> => {
      await writeMergeState(runtime, visitor.subject, {
        status: "pending",
        account: party.subject,
        at: runtime.now,
      });
      await enqueue(runtime.env, [
        {
          kind: "merge",
          request: {
            anonymous: visitor.subject,
            account: party.subject,
            occurredAt: toTimestamp(runtime.now),
          },
        },
      ]);
    };
    runtime.waitUntil(
      begin().catch((error: unknown) => log("merge_not_begun", { code: errorCode(error) })),
    );
    return null;
  }
  if (merge.state.status === "conflict" && kind === "page" && session.request.method === "GET") {
    return redirect(withReturn(GATE_WELL_KNOWN.merge, returnTo), 302);
  }
  return null;
}

/** Handles a request that is not for one of the middleware's own paths. */
export async function handleRequest(runtime: Runtime, request: Request): Promise<Response> {
  // The path was normalised once (index.ts): it is the path the decisions are for.
  const session = await openSession(runtime, request, { path: new URL(request.url).pathname });
  observePolicy(runtime);
  const { url, decisions } = session;
  const routeMap = await routeMapOfApp(runtime);
  const kind = clientRequestKind(request.method, request.headers);
  const route = decideRoute(decisions, routeMap, kind, request.method, url.pathname);
  const returnTo = `${url.pathname}${url.search}`;
  if (!routeMap && runtime.config.policySource === "served") {
    // Without a map nothing is validated before forwarding. That is a finding of its own.
    noteDrift({
      kind: "route_map_missing",
      method: "GET",
      path: APP_WELL_KNOWN.routeMap,
      declarations: [],
      policyVersion: session.bundle?.version.number ?? null,
    });
  }

  if (route.outsideZone.length > 0) {
    // Code of a declaration with zones may run only on routes inside them (protocol §13).
    noteDrift({
      kind: "route_outside_zone",
      method: request.method.toUpperCase(),
      path: route.where,
      declarations: route.outsideZone,
      policyVersion: session.bundle?.version.number ?? null,
    });
  }

  const prompt = mergeStep(session, kind, returnTo);
  const cookies = session.identity.setCookies;
  const own = (response: Response): Response => {
    runtime.waitUntil(flushReports(runtime.env, runtime.now));
    return withCookies(response, cookies);
  };
  if (prompt) return own(prompt);

  const { action } = route;
  if (action.action === "fail" || action.action === "warn") {
    noteDrift({
      kind: "declaration_not_offered",
      method: request.method.toUpperCase(),
      path: route.where,
      declarations: action.declarations,
      policyVersion: session.bundle?.version.number ?? null,
    });
  }
  if (action.action === "fail") {
    return own(problemResponse(declarationNotOfferedProblem(action.declarations)));
  }
  if (action.action === "refuse") {
    return own(
      problemResponse(consentRequiredProblem(action.declarations, GATE_WELL_KNOWN.consent)),
    );
  }
  // A page is interrupted with the consent page when its route needs consent that can be asked
  // for, and when the party must be asked at this visit for something that is active on this
  // path: never asked, expired or due again, a new version, or the entry of a zone.
  const navigation = kind === "page" && request.method === "GET";
  if (action.action === "consent_page" || (navigation && decisions.ask)) {
    return own(redirect(consentPath(returnTo), 302));
  }

  let origin: Response;
  try {
    origin = await forward(session, route);
  } catch (error) {
    log("origin_unreachable", { code: errorCode(error) });
    return own(new Response(null, { status: 502, headers: { "cache-control": "no-store" } }));
  }
  return finishResponse(session, route, origin, cookies);
}
