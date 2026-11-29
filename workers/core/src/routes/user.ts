/**
 * The user API: what the user dashboard, the end user's privacy centre, talks to (scope: "User
 * dashboard: choices, versions, export and deletion requests brokered to the app"). Its own route
 * tree, authenticated by the identity token the app mints (protocol §9).
 */
import {
  computeAcceptance,
  DocumentSchema,
  EventContextSchema,
  HashSchema,
  LocaleSchema,
  PurposeIdSchema,
  RegionSchema,
  REQUEST_KINDS,
  RequestIdSchema,
  subjectKind,
  timestampMs,
  toTimestamp,
} from "@consentedge/schema";
import type { Hash } from "@consentedge/schema";
import { Hono, type Context } from "hono";
import * as v from "valibot";
import { bearerToken } from "../auth/app-token.ts";
import { forbidden, unauthorized } from "../auth/refusal.ts";
import { openSession, requireAuthority, requireUser } from "../auth/user.ts";
import { documentStates } from "../entitlements/documents.ts";
import type { CoreEnv, UserCaller } from "../env.ts";
import { recordCoreEvent, type RecordContext } from "../events/core-events.ts";
import { withStore } from "../http/context.ts";
import { HttpProblem } from "../http/problem.ts";
import { jsonBody, parseInput } from "../http/validate.ts";
import { loadSettings } from "../policy/settings.ts";
import { fileRequest, refreshRequest, viewRequest } from "../requests/service.ts";
import type { PolicyVersionRow, Store } from "../store/index.ts";
import { choiceRefusal, loadChoices } from "../user/choices.ts";
import { currentVersions, versionSections } from "../user/versions.ts";

/** Where the user API is mounted. */
export const USER_API = "/user/api";

const VariantSchema = v.object({
  locale: v.exactOptional(LocaleSchema),
  region: v.exactOptional(RegionSchema),
});

const ChoiceSchema = v.strictObject({
  purpose: PurposeIdSchema,
  granted: v.boolean(),
  /** The published version the user had in front of them, if any. */
  policy: v.exactOptional(HashSchema),
  context: v.exactOptional(EventContextSchema),
});

const PolicyRefSchema = v.strictObject({
  policy: HashSchema,
  context: v.exactOptional(EventContextSchema),
});

const RequestSchema = v.strictObject({
  kind: v.picklist(REQUEST_KINDS),
  /** For an erasure: only the data stored for this purpose. */
  purpose: v.exactOptional(PurposeIdSchema),
});

function recordContext(c: Context<CoreEnv>): RecordContext {
  return {
    store: c.var.store,
    queue: c.env.WEBHOOK_QUEUE,
    now: c.var.deps.now(),
    skewWindowMs: c.var.config.skewWindowMs,
    origin: c.var.config.origin,
  };
}

/** The actor and authority members of an event the session's actor causes. */
function actorOf(user: UserCaller): { actor: string; authority: UserCaller["claims"]["auth"] } {
  return { actor: user.claims.sub, authority: user.claims.auth };
}

/** Answers 403 unless the session's subject is one its actor may act for in person. */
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

/**
 * The moment from which a new consent counts again, if the subject's withdrawal of or objection
 * to the purpose is so recent that it would still win over a consent given now (protocol section
 * 6: "If a `withdrawn` or `objected` event lies within the skew window of a later `granted`
 * event, the withdrawal wins"). Null when a consent given now counts.
 */
async function withdrawalHolds(
  store: Store,
  user: UserCaller,
  purpose: string,
  context: Pick<RecordContext, "now" | "skewWindowMs">,
): Promise<string | null> {
  const grants = await store.getGrants(user.app.id, user.claims.sbj);
  const grant = grants.find((candidate) => candidate.purpose === purpose);
  if (!grant || grant.state === "granted") return null;
  const until = timestampMs(grant.occurredAt) + context.skewWindowMs;
  // One millisecond past the window is the first moment that counts.
  return context.now > until ? null : toTimestamp(until + 1);
}

/** The published version with this ID of the session's app; 404 otherwise. */
async function publishedVersion(c: Context<CoreEnv>, id: Hash): Promise<PolicyVersionRow> {
  const row = await c.var.store.getPolicyVersion(id);
  if (!row || row.app !== c.var.user.app.id || row.state !== "published") {
    throw new HttpProblem("not_found", { detail: "No such published policy version." });
  }
  return row;
}

/** A published version as a user sees it. */
function versionView(row: PolicyVersionRow) {
  return {
    id: row.id,
    document: row.version.document,
    locale: row.version.locale,
    region: row.version.region,
    revision: row.revision,
    tier: row.tier,
    effectiveAt: row.version.effectiveAt,
    publishedAt: row.publishedAt,
  };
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
        org: session.claims.org ?? null,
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
      org: claims.org ?? null,
      authority: claims.auth,
      expiresAt: toTimestamp(claims.exp * 1000),
    });
  });

  routes.get("/choices", async (c) => {
    const variant = parseInput(VariantSchema, c.req.query(), "query");
    return c.json(await loadChoices(c.var.store, c.var.user, variant, c.var.deps.now()));
  });

  routes.post("/choices", async (c) => {
    const input = parseInput(ChoiceSchema, await jsonBody(c), "choice");
    const { user, store } = c.var;
    const manifest = await store.getPublishedManifest(user.app.id);
    const purpose = manifest?.manifest.purposes.find((p) => p.id === input.purpose);
    if (!purpose) throw new HttpProblem("not_found", { detail: "No such purpose." });
    const refusal = choiceRefusal(user, purpose);
    if (refusal !== null) {
      throw forbidden(refusal, "This session may not decide on this purpose.");
    }
    // Withdrawing is always possible (legal rule C5); granting needs the purpose to be on offer.
    if (input.granted && !(await store.enabledPurposes([purpose.id])).has(purpose.id)) {
      throw new HttpProblem("conflict", {
        detail: "The deployment has not enabled this purpose.",
        extensions: { code: "purpose_disabled" },
      });
    }
    if (input.policy !== undefined) await publishedVersion(c, input.policy);
    const context = recordContext(c);
    if (input.granted) {
      // A consent given within the skew window after a withdrawal is set aside when the grant is
      // computed: the withdrawal wins (protocol section 6). Recording it would tell the user
      // "saved" for a decision that does not count, so it is refused with the time from which it
      // will.
      const retryAt = await withdrawalHolds(store, user, purpose.id, context);
      if (retryAt !== null) {
        throw new HttpProblem("conflict", {
          detail: "Consent was withdrawn a moment ago; it can be given again shortly.",
          extensions: { code: "withdrawn_recently", retryAt },
        });
      }
    }
    const event = await recordCoreEvent(context, user.app.id, {
      v: 0,
      type: input.granted ? "granted" : "withdrawn",
      subject: user.claims.sbj,
      ...actorOf(user),
      purpose: purpose.id,
      revision: purpose.revision,
      ...(purpose.section === undefined ? {} : { section: purpose.section.hash }),
      ...(input.policy === undefined ? {} : { policy: input.policy }),
      occurredAt: toTimestamp(context.now),
      origin: "core",
      ...(input.context === undefined ? {} : { context: input.context }),
    });
    return c.json({ event: event.id, purpose: purpose.id, granted: input.granted }, 201);
  });

  routes.get("/documents", async (c) => {
    const variant = parseInput(VariantSchema, c.req.query(), "query");
    const { user, store } = c.var;
    const published = await store.listPolicyVersions(user.app.id, { state: "published" });
    const states = documentStates(published);
    const events = await store.subjectDocumentEvents(user.app.id, user.claims.sbj);
    const documents = [];
    const current = currentVersions(published, variant, await loadSettings(store));
    for (const [document, row] of [...current].toSorted(([a], [b]) => a.localeCompare(b))) {
      const revision = states.get(document)?.revision ?? row.revision;
      const acceptance = computeAcceptance(events, { document, currentRevision: revision });
      documents.push({
        ...versionView(row),
        // The document's revision in force, which an acceptance names.
        revision,
        // `accepted` at this revision, `outdated` (only an older one), or `none`.
        acceptance: acceptance.state,
        acceptedRevision: acceptance.revision ?? null,
        sections: await versionSections(store, row),
      });
    }
    return c.json({ documents });
  });

  routes.get("/documents/:document/versions", async (c) => {
    const document = parseInput(DocumentSchema, c.req.param("document"), "document");
    const variant = parseInput(VariantSchema, c.req.query(), "query");
    const rows = await c.var.store.listPolicyVersions(c.var.user.app.id, {
      document,
      state: "published",
    });
    const versions = rows
      .filter(
        (row) =>
          (variant.locale === undefined || row.version.locale === variant.locale) &&
          (variant.region === undefined || row.version.region === variant.region),
      )
      .toReversed()
      .map(versionView);
    return c.json({ document, versions });
  });

  routes.get("/policy-versions/:id", async (c) => {
    const row = await publishedVersion(
      c,
      parseInput(HashSchema, c.req.param("id"), "policy version ID"),
    );
    return c.json({
      policyVersion: { ...versionView(row), sections: await versionSections(c.var.store, row) },
    });
  });

  routes.post("/acceptances", async (c) => {
    const input = parseInput(PolicyRefSchema, await jsonBody(c), "acceptance");
    const { user, store } = c.var;
    requireAuthority(user, "terms.accept");
    assertActsForSubject(user);
    const row = await publishedVersion(c, input.policy);
    const published = await store.listPolicyVersions(user.app.id, {
      document: row.version.document,
      state: "published",
    });
    const newest = published.findLast(
      (other) =>
        other.version.locale === row.version.locale && other.version.region === row.version.region,
    );
    if (newest?.id !== row.id) {
      throw new HttpProblem("conflict", {
        detail: "A newer version of the document is in force.",
        extensions: { code: "superseded", policy: newest?.id },
      });
    }
    const revision = documentStates(published).get(row.version.document)?.revision ?? row.revision;
    const context = recordContext(c);
    const event = await recordCoreEvent(context, user.app.id, {
      v: 0,
      type: "accepted",
      subject: user.claims.sbj,
      ...actorOf(user),
      document: row.version.document,
      policy: row.id,
      revision,
      occurredAt: toTimestamp(context.now),
      origin: "core",
      ...(input.context === undefined ? {} : { context: input.context }),
    });
    return c.json({ event: event.id, document: row.version.document, revision }, 201);
  });

  routes.post("/notices", async (c) => {
    const input = parseInput(PolicyRefSchema, await jsonBody(c), "notice");
    const { user } = c.var;
    assertActsForSubject(user);
    const row = await publishedVersion(c, input.policy);
    const context = recordContext(c);
    const event = await recordCoreEvent(context, user.app.id, {
      v: 0,
      type: "notice_shown",
      subject: user.claims.sbj,
      ...actorOf(user),
      document: row.version.document,
      policy: row.id,
      occurredAt: toTimestamp(context.now),
      origin: "core",
      ...(input.context === undefined ? {} : { context: input.context }),
    });
    return c.json({ event: event.id, document: row.version.document }, 201);
  });

  routes.get("/requests", async (c) => {
    const { user, store } = c.var;
    const now = c.var.deps.now();
    const requests = await store.listRequests({ app: user.app.id, subject: user.claims.sbj });
    return c.json({ requests: requests.map((request) => viewRequest(request, now)) });
  });

  routes.post("/requests", async (c) => {
    const input = parseInput(RequestSchema, await jsonBody(c), "request");
    const { user } = c.var;
    requireAuthority(user, "data.request");
    assertActsForSubject(user);
    if (input.kind === "export" && input.purpose !== undefined) {
      throw new HttpProblem("invalid_request", { detail: "An export has no purpose." });
    }
    const context = recordContext(c);
    const request = await fileRequest(context, user, input.kind, input.purpose);
    return c.json({ request: viewRequest(request, context.now) }, 201);
  });

  routes.get("/requests/:id", async (c) => {
    const id = parseInput(RequestIdSchema, c.req.param("id"), "request ID");
    const { user, store } = c.var;
    const request = await store.getRequest(id);
    if (!request || request.app !== user.app.id || request.subject !== user.claims.sbj) {
      throw new HttpProblem("not_found", { detail: "No such request." });
    }
    // Asks the app while the user waits: this is how a download link reaches the user.
    const view = await refreshRequest(
      { ...recordContext(c), env: c.env, deps: c.var.deps, origin: c.var.config.origin },
      request,
      user.app,
    );
    return c.json({ request: view });
  });

  routes.get("/records", async (c) => {
    const { user, store } = c.var;
    return c.json({
      subject: user.claims.sbj,
      events: await store.subjectEvents(user.app.id, user.claims.sbj),
    });
  });

  return routes;
}
