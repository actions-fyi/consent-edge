/**
 * The user API: what the privacy portal talks to (choices, active withdrawal, explicit grants,
 * policy versions, export and erasure requests). Its own route tree, authenticated by the
 * identity token the app mints (protocol §10).
 */
import {
  ConsentProofSchema,
  DeclarationIdListSchema,
  DeclarationIdSchema,
  MAX_DECLARATIONS_PER_EVENT,
  REQUEST_KINDS,
  RequestIdSchema,
  subjectKind,
  toTimestamp,
} from "@consentedge/schema";
import { Hono, type Context } from "hono";
import * as v from "valibot";
import { bearerToken } from "../auth/app-token.ts";
import { forbidden, unauthorized } from "../auth/refusal.ts";
import { openSession, requireAuthority, requireUser } from "../auth/user.ts";
import { partyState } from "../consents/state.ts";
import type { CoreEnv, UserCaller } from "../env.ts";
import { knownDeclarations } from "../events/intake.ts";
import { withStore } from "../http/context.ts";
import { HttpProblem } from "../http/problem.ts";
import { jsonBody, parseInput } from "../http/validate.ts";
import { loadSettings } from "../policy/settings.ts";
import { servePolicy } from "../policy/serve.ts";
import { fileRequest, refreshRequest, viewRequest, viewRequests } from "../requests/service.ts";
import {
  choicesView,
  grantFromPortal,
  guidanceFor,
  mayConsent,
  visitOf,
  withdrawFromPortal,
  type PortalContext,
} from "../user/portal.ts";
import type {
  PortalRequestView,
  RequestView,
  VersionsView,
  VersionView,
  WithdrawalView,
} from "../user/types.ts";
import { numberOf } from "./policy.ts";

/** Where the user API is mounted. */
export const USER_API = "/user/api";

const declarationList = v.pipe(
  DeclarationIdListSchema,
  v.minLength(1),
  v.maxLength(MAX_DECLARATIONS_PER_EVENT),
);

/**
 * Valibot schema for the body of `POST /user/api/consents`: the declarations the party switches
 * on, and the proof of consent the portal's page recorded.
 */
export const PortalConsentSchema = v.strictObject({
  declarations: declarationList,
  proof: ConsentProofSchema,
});

/** Valibot schema for the body of `POST /user/api/withdrawals`. */
export const PortalWithdrawalSchema = v.strictObject({ declarations: declarationList });

const RequestSchema = v.strictObject({
  kind: v.picklist(REQUEST_KINDS),
  /** For an erasure: only the data labelled with this declaration. */
  declaration: v.exactOptional(DeclarationIdSchema),
});

function portalContext(c: Context<CoreEnv>): PortalContext {
  return {
    store: c.var.store,
    queue: c.env.WEBHOOK_QUEUE,
    now: c.var.deps.now(),
    skewWindowMs: c.var.config.skewWindowMs,
    origin: c.var.config.origin,
    env: c.env,
  };
}

/** How many records one subject may cause in the privacy portal per hour. */
export const USER_WRITES_PER_HOUR = 60;

const HOUR_MS = 3_600_000;

/**
 * Counts a write against the subject's budget for the current hour and answers 429 when it is
 * spent. The log is append-only and shared by all apps: without a bound, one signed-in user
 * could fill it.
 */
async function spendWrite(c: Context<CoreEnv>): Promise<void> {
  const { user, store } = c.var;
  const now = c.var.deps.now();
  const window = Math.floor(now / HOUR_MS) * HOUR_MS;
  const allowed = await store.spendWriteBudget(
    `${user.app.id}:${user.claims.sbj}:${window}`,
    USER_WRITES_PER_HOUR,
    toTimestamp(window + HOUR_MS),
  );
  if (allowed) return;
  const retryAfter = Math.max(1, Math.ceil((window + HOUR_MS - now) / 1000));
  throw new HttpProblem(
    "rate_limited",
    { detail: "Too many changes in a short time. Try again later." },
    { "retry-after": String(retryAfter) },
  );
}

/** Answers 403 unless the session's party is one its actor may act for in person. */
function assertActsForSubject(user: UserCaller): void {
  const kind = subjectKind(user.claims.sbj);
  if (kind === "device") {
    throw forbidden(
      "device_subject",
      "A device subject has no actor; nothing is recorded for it here.",
    );
  }
  if (kind === "person" && user.claims.sbj !== user.claims.sub) {
    throw forbidden("not_the_data_subject", "A person acts for themselves only.");
  }
}

/** Answers 403 unless the session may grant and withdraw for its party. */
function assertMayConsent(user: UserCaller): void {
  requireAuthority(user, "consent.manage");
  assertActsForSubject(user);
  if (!mayConsent(user)) throw forbidden("missing_authority", "The session may not consent.");
}

/**
 * Adds to requests what the portal shows with them: for an erasure, the guidance for what the
 * user deletes themselves (protocol §12, "Deletion guidance").
 */
async function withGuidance(
  c: Context<CoreEnv>,
  requests: readonly RequestView[],
): Promise<PortalRequestView[]> {
  const { store, user } = c.var;
  const erasures = requests.filter((request) => request.kind === "erasure");
  const all = erasures.length > 0 ? await guidanceFor(store, user.app.id, "all") : [];
  return requests.map((request) => ({
    ...request,
    guidance:
      request.kind !== "erasure"
        ? []
        : all.filter(
            (entry) => request.declaration === null || entry.declaration === request.declaration,
          ),
  }));
}

/** Everything under {@link USER_API}. */
export function userRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();
  routes.use("*", withStore());
  routes.use("*", async (c, next) => {
    await next();
    c.header("cache-control", "no-store");
  });

  // The only endpoint that takes the app's identity token; it answers with core's session token.
  routes.post("/session", async (c) => {
    const token = bearerToken(c);
    if (!token) throw unauthorized("missing_token", "An identity token is required.");
    const session = await openSession(c, token);
    return c.json(
      {
        token: session.token,
        expiresAt: session.expiresAt,
        app: session.claims.iss,
        actor: session.claims.sub,
        subject: session.claims.sbj,
        authority: session.claims.auth,
      },
      201,
    );
  });

  routes.use("*", requireUser());

  routes.get("/session", (c) => {
    const { claims, app } = c.var.user;
    return c.json({
      app: app.id,
      actor: claims.sub,
      subject: claims.sbj,
      authority: claims.auth,
      expiresAt: toTimestamp(claims.exp * 1000),
    });
  });

  // The party's choices per declaration, grouped by category, with the text of each block.
  routes.get("/choices", async (c) => {
    const { user, store } = c.var;
    return c.json(await choicesView(store, user, visitOf(c, user), c.var.deps.now()));
  });

  // An explicit grant, also of a declaration Global Privacy Control refuses. Needs a proof.
  routes.post("/consents", async (c) => {
    const input = parseInput(PortalConsentSchema, await jsonBody(c), "consent");
    const { user } = c.var;
    assertMayConsent(user);
    await spendWrite(c);
    const response = await grantFromPortal(
      portalContext(c),
      user,
      visitOf(c, user),
      input.declarations,
      input.proof,
    );
    return c.json(response, response.status === "stored" ? 201 : 200);
  });

  // An active withdrawal. It takes effect at once. The answer says what is left for the user to
  // delete themselves.
  routes.post("/withdrawals", async (c) => {
    const input = parseInput(PortalWithdrawalSchema, await jsonBody(c), "withdrawal");
    const { user, store } = c.var;
    assertMayConsent(user);
    await spendWrite(c);
    const context = portalContext(c);
    const event = await withdrawFromPortal(context, user, input.declarations);
    const { state } = await partyState(store, user.app, user.claims.sbj, context.now);
    const view: WithdrawalView = {
      id: event.id,
      state,
      guidance: await guidanceFor(store, user.app.id, input.declarations),
    };
    return c.json(view, 201);
  });

  // The policy versions that are or were in force, newest first, and which one the party
  // answered last.
  routes.get("/versions", async (c) => {
    const { user, store } = c.var;
    const [rows, party] = await Promise.all([
      store.listPolicies(user.app.id),
      partyState(store, user.app, user.claims.sbj, c.var.deps.now()),
    ]);
    const view: VersionsView = {
      answered: party.state.answered,
      versions: rows
        .filter((row) => row.inForceAt !== null)
        .map((row) => ({
          number: row.version.number,
          state: row.version.state,
          locale: row.version.locale,
          tier: row.version.tier,
          effectiveAt: row.version.effectiveAt,
          inForceAt: row.inForceAt,
          supersededAt: row.supersededAt,
        })),
    };
    return c.json(view);
  });

  // One version as it is or was served to this visitor: Markdown and the structured view.
  routes.get("/versions/:number", async (c) => {
    const { user, store } = c.var;
    const row = await store.getPolicy(user.app.id, numberOf(c));
    if (!row || row.inForceAt === null) {
      throw new HttpProblem("not_found", { detail: "No such policy version." });
    }
    const settings = await loadSettings(store);
    const visit = visitOf(c, user);
    const rendered = servePolicy(row, {
      jurisdiction: visit.jurisdiction,
      rights: settings.rightsSections,
      deployment: settings.variables,
    });
    if (!rendered.ok) {
      throw new HttpProblem("conflict", {
        detail: "The version cannot be rendered: a variable has no value.",
        extensions: { code: "missing_variables", missing: rendered.missing },
      });
    }
    const view: VersionView = {
      number: row.version.number,
      state: row.version.state,
      effectiveAt: row.version.effectiveAt,
      markdown: rendered.markdown,
      view: rendered.view,
    };
    return c.json(view);
  });

  // Reading requests needs what filing one needs: the status of a completed export carries the
  // link to the subject's data.
  routes.get("/requests", async (c) => {
    const { user, store } = c.var;
    requireAuthority(user, "data.request");
    assertActsForSubject(user);
    const now = c.var.deps.now();
    const requests = await store.listRequests({ app: user.app.id, subject: user.claims.sbj });
    return c.json({
      requests: await withGuidance(c, await viewRequests(store, requests, now)),
    });
  });

  routes.post("/requests", async (c) => {
    const input = parseInput(RequestSchema, await jsonBody(c), "request");
    const { user, store } = c.var;
    requireAuthority(user, "data.request");
    assertActsForSubject(user);
    const { declaration } = input;
    if (input.kind === "export" && declaration !== undefined) {
      throw new HttpProblem("invalid_request", { detail: "An export has no declaration." });
    }
    if (declaration !== undefined) {
      // Only a declaration the app's policy has or had: an erasure for anything else would
      // erase nothing and still be reported as done.
      const known = await knownDeclarations(store, user.app.id);
      if (!known.some((entry) => entry.id === declaration)) {
        throw new HttpProblem("not_found", { detail: "No such declaration." });
      }
    }
    const open = (
      await store.listRequests({ app: user.app.id, subject: user.claims.sbj, open: true })
    ).find(
      (request) => request.kind === input.kind && request.declaration === (declaration ?? null),
    );
    if (open) {
      throw new HttpProblem("conflict", {
        detail: "A request of this kind is already open.",
        extensions: { code: "request_open", request: open.id },
      });
    }
    const context = portalContext(c);
    await spendWrite(c);
    const request = await fileRequest(context, user, input.kind, declaration);
    const [view] = await withGuidance(c, [viewRequest(request, context.now)]);
    return c.json({ request: view }, 201);
  });

  routes.get("/requests/:id", async (c) => {
    const id = parseInput(RequestIdSchema, c.req.param("id"), "request ID");
    const { user, store } = c.var;
    requireAuthority(user, "data.request");
    assertActsForSubject(user);
    const request = await store.getRequest(id);
    if (!request || request.app !== user.app.id || request.subject !== user.claims.sbj) {
      throw new HttpProblem("not_found", { detail: "No such request." });
    }
    // Asks the app while the user waits: this is how a download link reaches the user.
    const view = await refreshRequest(
      { ...portalContext(c), env: c.env, deps: c.var.deps },
      request,
      user.app,
    );
    const [withIt] = await withGuidance(c, [view]);
    return c.json({ request: withIt });
  });

  // The party's own records. No authority scope is about reading them, so the rule is the one
  // for acting in person: a person reads their own, and an organisation's are read by whoever
  // the app let act for it.
  routes.get("/records", async (c) => {
    const { user, store } = c.var;
    assertActsForSubject(user);
    return c.json({
      subject: user.claims.sbj,
      events: await store.subjectEvents(user.app.id, user.claims.sbj),
    });
  });

  return routes;
}
