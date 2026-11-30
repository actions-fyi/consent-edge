/**
 * The policy endpoints (protocol §6, §11): the middleware reports the `PRIVACY.md` it read, the
 * middleware and the app read the version in force and the history, an administrator authors a
 * policy for a site without the SDK, and the privacy contact approves or rejects a version.
 */
import {
  PolicyApproveRequestSchema,
  PolicyAuthoredRequestSchema,
  PolicyObservedRequestSchema,
  PolicyVersionNumberSchema,
  ROUTES,
  toTimestamp,
} from "@consentedge/schema";
import type {
  PolicyDecisionResponse,
  PolicySource,
  PolicyInForceResponse,
  PolicyVersionRecord,
  PolicyVersionsResponse,
  SiteSettings,
} from "@consentedge/schema";
import { Hono, type Context } from "hono";
import * as v from "valibot";
import { requireAdmin } from "../auth/admin.ts";
import { requireCaller } from "../auth/app-token.ts";
import { forbidden } from "../auth/refusal.ts";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import { jsonBody, parseInput } from "../http/validate.ts";
import { approvePolicy, rejectPolicy, type LifecycleContext } from "../policy/lifecycle.ts";
import { observePolicy } from "../policy/observe.ts";
import {
  contactOf,
  isContact,
  loadSettings,
  privacyContactOf,
  siteSettingsOf,
} from "../policy/settings.ts";
import type { AppRecord } from "../store/index.ts";

const NumberParamSchema = v.pipe(
  v.string(),
  v.regex(/^[1-9]\d{0,8}$/, "Expected a version number"),
  v.transform(Number),
  PolicyVersionNumberSchema,
);

/** The registered app a path names, or `not_found`. */
export async function appOf(c: Context<CoreEnv>): Promise<AppRecord> {
  const app = await c.var.store.getApp(c.req.param("app") ?? "");
  if (!app) throw new HttpProblem("not_found", { detail: "No such app." });
  return app;
}

/** The version number a path names. */
export function numberOf(c: Context<CoreEnv>): number {
  return parseInput(NumberParamSchema, c.req.param("number"), "version number");
}

/** What a lifecycle move needs, from a request. */
export function lifecycleContext(c: Context<CoreEnv>): LifecycleContext {
  return {
    store: c.var.store,
    queue: c.env.WEBHOOK_QUEUE,
    now: c.var.deps.now(),
    origin: c.var.config.origin,
  };
}

/**
 * Answers 403 `not_privacy_contact` unless the administrator is the privacy contact of the app:
 * the app's own if it names one, the deployment's otherwise. Approval is theirs alone.
 */
export async function requirePrivacyContact(c: Context<CoreEnv>, app: AppRecord) {
  const settings = await loadSettings(c.var.store);
  if (!isContact(privacyContactOf(settings, app), c.var.admin)) {
    throw forbidden(
      "not_privacy_contact",
      "Only the privacy contact approves or rejects policy versions.",
    );
  }
  return settings;
}

/**
 * The policy of a site has one source (protocol §6): the app serves it, or an administrator
 * writes it. The first version decides. Content of the other source answers `conflict`, code
 * `policy_source_mismatch`: an authored text must not replace what an app with the SDK serves,
 * and what the middleware reads from a site must not replace an authored policy.
 */
export async function requireSource(
  c: Context<CoreEnv>,
  app: string,
  source: PolicySource,
): Promise<void> {
  const latest = await c.var.store.latestPolicy(app);
  if (latest && latest.version.source !== source) {
    throw new HttpProblem("conflict", {
      detail: `The policy of this site is ${latest.version.source}, not ${source}.`,
      extensions: { code: "policy_source_mismatch", source: latest.version.source },
    });
  }
}

/** `POST …/policy/authored`: an administrator writes the policy of a site without the SDK. */
export async function authored(c: Context<CoreEnv>): Promise<Response> {
  const app = await appOf(c);
  const input = parseInput(PolicyAuthoredRequestSchema, await jsonBody(c), "policy");
  await requireSource(c, app.id, "authored");
  const response = await observePolicy(
    { store: c.var.store, queue: c.env.WEBHOOK_QUEUE },
    app.id,
    input.content,
    "authored",
    toTimestamp(c.var.deps.now()),
    c.var.config.origin,
  );
  return c.json(response, response.status === "created" ? 201 : 200);
}

/** `POST …/approve`: the privacy contact approves a version with the variable values. */
export async function approve(c: Context<CoreEnv>): Promise<Response> {
  const app = await appOf(c);
  const number = numberOf(c);
  const input = parseInput(PolicyApproveRequestSchema, await jsonBody(c), "approval");
  await requirePrivacyContact(c, app);
  const version = await approvePolicy(lifecycleContext(c), app.id, number, {
    variables: input.variables,
    effectiveAt: input.effectiveAt,
    approvedBy: contactOf(c.var.admin),
  });
  const response: PolicyDecisionResponse = { version };
  return c.json(response);
}

/** `POST …/reject`: the privacy contact rejects a version. */
export async function reject(c: Context<CoreEnv>): Promise<Response> {
  const app = await appOf(c);
  const number = numberOf(c);
  parseInput(v.strictObject({}), await jsonBody(c), "body");
  await requirePrivacyContact(c, app);
  const version = await rejectPolicy(lifecycleContext(c), app.id, number, contactOf(c.var.admin));
  const response: PolicyDecisionResponse = { version };
  return c.json(response);
}

/** The policy endpoints of the protocol. */
export function policyRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  routes.post(ROUTES.policyObserved.path, requireCaller("gate"), async (c) => {
    const input = parseInput(PolicyObservedRequestSchema, await jsonBody(c), "report");
    await requireSource(c, c.var.caller.app.id, "served");
    const response = await observePolicy(
      { store: c.var.store, queue: c.env.WEBHOOK_QUEUE },
      c.var.caller.app.id,
      input.content,
      "served",
      // Core's own clock orders the versions; the middleware's time is not trusted for that.
      toTimestamp(c.var.deps.now()),
      c.var.config.origin,
    );
    return c.json(response, response.status === "created" ? 201 : 200);
  });

  routes.get(ROUTES.policyInForce.path, requireCaller("gate", "app"), async (c) => {
    const { store } = c.var;
    const app = c.var.caller.app.id;
    const [inForce, latest] = await Promise.all([
      store.policyInForce(app),
      store.latestPolicy(app),
    ]);
    if (!inForce) {
      throw new HttpProblem("not_found", { detail: "No policy version is in force." });
    }
    const response: PolicyInForceResponse = {
      version: inForce.version,
      content: inForce.content,
      pending: latest?.version.state === "pending" ? latest.version.number : null,
    };
    return c.json(response);
  });

  routes.get(ROUTES.siteSettings.path, requireCaller("gate", "app"), async (c) => {
    const response: SiteSettings = siteSettingsOf(
      await loadSettings(c.var.store),
      c.var.caller.app,
    );
    return c.json(response);
  });

  routes.get(ROUTES.policyVersions.path, requireCaller("gate", "app"), async (c) => {
    const rows = await c.var.store.listPolicies(c.var.caller.app.id);
    const response: PolicyVersionsResponse = { versions: rows.map((row) => row.version) };
    return c.json(response);
  });

  routes.get(ROUTES.policyVersion.path, requireCaller("gate", "app"), async (c) => {
    const row = await c.var.store.getPolicy(c.var.caller.app.id, numberOf(c));
    if (!row) throw new HttpProblem("not_found", { detail: "No such policy version." });
    const response: PolicyVersionRecord = { version: row.version, content: row.content };
    return c.json(response);
  });

  routes.post(ROUTES.policyAuthored.path, requireAdmin(), (c) => authored(c));
  routes.post(ROUTES.policyApprove.path, requireAdmin(), (c) => approve(c));
  routes.post(ROUTES.policyReject.path, requireAdmin(), (c) => reject(c));

  return routes;
}
