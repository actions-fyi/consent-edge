/**
 * Sites and apps in the admin API (architecture: `apps`): where an app publishes its keys and
 * listens, the origin of its middleware, the validity of a consent and the ask-again lead, the mode of the
 * Content-Security-Policy, the regional rules, the template variables and the privacy contact.
 */
import { proposeChangedValues } from "../policy/values.ts";
import {
  AppSlugSchema,
  CSP_MODES,
  DEFAULT_ASK_AGAIN_LEAD,
  DEFAULT_CONSENT_VALIDITY,
  DurationSchema,
  durationSeconds,
  periodsProblem,
  REGION_RULES,
  REGION_SOURCE,
  toTimestamp,
} from "@consentedge/schema";
import { Hono } from "hono";
import * as v from "valibot";
import { gateOrigin } from "../auth/app-token.ts";
import { isAcceptableJwksUrl } from "../auth/jwks-cache.ts";
import { forbidden } from "../auth/refusal.ts";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import { jsonBody, parseInput } from "../http/validate.ts";
import { isContact, loadSettings, privacyContactOf } from "../policy/settings.ts";
import { ContactSchema, VariablesSchema } from "./setup.ts";

const acceptableUrl = v.pipe(
  v.string(),
  v.maxLength(2000),
  v.check(isAcceptableJwksUrl, "Expected an https URL"),
);

const ruleIds = new Set(REGION_RULES.map((rule) => rule.id));

/**
 * Valibot schema for the body of `PUT /admin/api/apps/:app`. Members left out get their
 * defaults: no base URL, no middleware, a validity of one year, an ask-again lead of 90 days
 * (shortened to fit a validity that is not longer), report-only, every regional
 * rule consentedge ships, no variables of its own, the deployment's privacy contact.
 */
export const AppSchema = v.strictObject({
  /** Where the app publishes its keys (protocol §10). */
  jwksUrl: acceptableUrl,
  /** Base URL of the endpoints the app implements (protocol §11). */
  baseUrl: v.exactOptional(v.nullable(acceptableUrl)),
  /** The origin of the site the middleware stands on, e.g. `https://www.example` (§12). */
  gateOrigin: v.exactOptional(
    v.nullable(
      v.pipe(
        v.string(),
        v.maxLength(300),
        v.check((value) => gateOrigin(value) !== null, "Expected an https origin without a path"),
      ),
    ),
  ),
  /**
   * How long a consent lasts: an ISO 8601 duration (protocol §7). The handler refuses one
   * shorter than the deployment allows (`MIN_VALIDITY_SECONDS`, a day unless set).
   */
  validity: v.exactOptional(DurationSchema),
  /**
   * How long before the expiry the party is asked again: an ISO 8601 duration, shorter than the
   * validity (protocol §7). `PT0S` asks only once the consent has expired.
   */
  askAgainLead: v.exactOptional(DurationSchema),
  cspMode: v.exactOptional(v.picklist(CSP_MODES)),
  /** The IDs of the regional rules chosen for the site; null for all (protocol §8). */
  regionRules: v.exactOptional(
    v.nullable(
      v.pipe(
        v.array(
          v.pipe(
            v.string(),
            v.check((id) => ruleIds.has(id), "Not a regional rule"),
          ),
        ),
        v.maxLength(REGION_RULES.length),
        v.check((ids) => new Set(ids).size === ids.length, "Must be distinct"),
      ),
    ),
  ),
  variables: v.exactOptional(VariablesSchema),
  privacyContact: v.exactOptional(v.nullable(ContactSchema)),
});

/**
 * The ask-again lead of a site whose settings name none: the default, or no lead when the
 * validity is not longer than the default lead. The lead is always shorter than the validity.
 */
export function defaultAskAgainLead(validity: string): string {
  return periodsProblem({ validity, askAgainLead: DEFAULT_ASK_AGAIN_LEAD }) === null
    ? DEFAULT_ASK_AGAIN_LEAD
    : "PT0S";
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Sites and apps (list, read, create or replace, remove) and the regional rules to choose from. */
export function appAdminRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  routes.get("/apps", async (c) => c.json({ apps: await c.var.store.listApps() }));

  routes.get("/apps/:app", async (c) => {
    const { store } = c.var;
    const app = await store.getApp(c.req.param("app"));
    if (!app) throw new HttpProblem("not_found", { detail: "No such app." });
    const [inForce, latest, settings] = await Promise.all([
      store.policyInForce(app.id),
      store.latestPolicy(app.id),
      loadSettings(store),
    ]);
    return c.json({
      app,
      /** The contact who decides on the app's versions: the app's own or the deployment's. */
      privacyContact: privacyContactOf(settings, app),
      policy: {
        inForce: inForce?.version.number ?? null,
        pending: latest?.version.state === "pending" ? latest.version.number : null,
        latest: latest?.version.number ?? null,
      },
    });
  });

  routes.put("/apps/:app", async (c) => {
    const id = parseInput(AppSlugSchema, c.req.param("app"), "app slug");
    const input = parseInput(AppSchema, await jsonBody(c), "app");
    const { store, admin } = c.var;
    const existing = await store.getApp(id);
    const validity = input.validity ?? DEFAULT_CONSENT_VALIDITY;
    if (durationSeconds(validity) < c.var.config.minValiditySec) {
      throw new HttpProblem("invalid_request", {
        detail: `The validity is shorter than this deployment allows (${c.var.config.minValiditySec} seconds).`,
        extensions: { code: "invalid_periods" },
      });
    }
    const askAgainLead = input.askAgainLead ?? defaultAskAgainLead(validity);
    const problem = periodsProblem({ validity, askAgainLead });
    if (problem !== null) {
      throw new HttpProblem("invalid_request", {
        detail: `${problem}.`,
        extensions: { code: "invalid_periods" },
      });
    }
    const next = {
      id,
      jwksUrl: input.jwksUrl,
      baseUrl: input.baseUrl ?? null,
      gateOrigin:
        input.gateOrigin === undefined || input.gateOrigin === null
          ? null
          : gateOrigin(input.gateOrigin),
      validity,
      askAgainLead,
      cspMode: input.cspMode ?? "report-only",
      regionRules: input.regionRules ?? null,
      variables: input.variables ?? {},
      privacyContact: input.privacyContact ?? null,
    };
    // What decides who approves, and what approved versions say, is the privacy contact's to
    // change once one is named: the contact of the app, and its variable values.
    const settings = await loadSettings(store);
    const contact = privacyContactOf(settings, existing);
    const changesApproval =
      !same(next.privacyContact, existing?.privacyContact ?? null) ||
      !same(next.variables, existing?.variables ?? {});
    if (contact !== null && changesApproval && !isContact(contact, admin)) {
      throw forbidden(
        "not_privacy_contact",
        "Only the privacy contact changes an app's privacy contact and template variables.",
      );
    }
    const app = await store.putApp(next, toTimestamp(c.var.deps.now()));
    // A value an approved version of the app uses has changed: the same text waits for approval
    // again, with the new values (protocol §6).
    if (existing && !same(next.variables, existing.variables)) {
      await proposeChangedValues(
        {
          store,
          queue: c.env.WEBHOOK_QUEUE,
          now: c.var.deps.now(),
          origin: c.var.config.origin,
        },
        app,
        settings,
      );
    }
    return c.json({ app }, existing ? 200 : 201);
  });

  // An app with records keeps its registration: whoever registered the slug again, with another
  // key set, would read the earlier app's subjects and events.
  routes.delete("/apps/:app", async (c) => {
    const id = c.req.param("app");
    if ((await c.var.store.getApp(id)) !== null && (await c.var.store.appHasRecords(id))) {
      throw new HttpProblem("conflict", {
        detail: "The app has records. Its registration is kept, so that its slug is not reused.",
        extensions: { code: "app_has_records" },
      });
    }
    if (!(await c.var.store.deleteApp(id))) {
      throw new HttpProblem("not_found", { detail: "No such app." });
    }
    return c.body(null, 204);
  });

  // The regional rules a site chooses from, with their review data (protocol §8), and where
  // they were generated from.
  routes.get("/region-rules", (c) => c.json({ source: REGION_SOURCE, rules: REGION_RULES }));

  return routes;
}
