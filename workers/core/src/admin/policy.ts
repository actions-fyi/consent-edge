/**
 * Policy versions in the admin API (protocol §5, §6): what waits for the privacy contact, each
 * version with its text, the diff base, the tier and its reasons, a preview as it would be
 * served, authoring for sites without the SDK, and the decisions.
 */
import { missingVariables } from "@consentedge/schema";
import { Hono } from "hono";
import * as v from "valibot";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import { parseInput } from "../http/validate.ts";
import { requiredVariables } from "../policy/lifecycle.ts";
import { compareWithInForce, policyOf, storedComparison } from "../policy/observe.ts";
import { jurisdictionFor, servePolicy } from "../policy/serve.ts";
import { isContact, loadSettings, privacyContactOf, variablesFor } from "../policy/settings.ts";
import { appOf, approve, authored, numberOf, reject } from "../routes/policy.ts";
import type { PolicyRow } from "../store/index.ts";
import type { PolicyVersionDetail, PolicyVersionSummary } from "./types.ts";

export type { PolicyVersionDetail, PolicyVersionSummary } from "./types.ts";

function summary(row: PolicyRow): PolicyVersionSummary {
  return {
    version: row.version,
    comparison: row.comparison,
    approvedBy: row.approvedBy,
    inForceAt: row.inForceAt,
    rejectedAt: row.rejectedAt,
    rejectedBy: row.rejectedBy,
    supersededAt: row.supersededAt,
  };
}

const PreviewQuerySchema = v.object({
  /** Where the preview's visitor is: Cloudflare's country and region codes. */
  country: v.exactOptional(v.pipe(v.string(), v.regex(/^[A-Za-z]{2}$/))),
  region: v.exactOptional(v.pipe(v.string(), v.regex(/^[A-Za-z0-9-]{1,6}$/))),
});

/** Policy versions: lists, one version for review, preview, authoring and decisions. */
export function policyAdminRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  // What waits for a decision, across apps, oldest first.
  routes.get("/policy/pending", async (c) => {
    const rows = await c.var.store.findPolicies({ state: "pending" });
    return c.json({
      versions: rows
        .toSorted((a, b) => (a.version.createdAt < b.version.createdAt ? -1 : 1))
        .map(summary),
    });
  });

  routes.get("/apps/:app/policy/versions", async (c) => {
    const app = await appOf(c);
    const rows = await c.var.store.listPolicies(app.id);
    return c.json({ versions: rows.map(summary) });
  });

  routes.get("/apps/:app/policy/versions/:number", async (c) => {
    const app = await appOf(c);
    const { store, admin } = c.var;
    const row = await store.getPolicy(app.id, numberOf(c));
    if (!row) throw new HttpProblem("not_found", { detail: "No such policy version." });
    const settings = await loadSettings(store);
    const pending = row.version.state === "pending";
    const inForce = await store.policyInForce(app.id);
    const base = pending
      ? inForce
      : row.version.comparedWith === null
        ? null
        : await store.getPolicy(app.id, row.version.comparedWith);
    const required = requiredVariables(row);
    const values = variablesFor(settings, app);
    const detail: PolicyVersionDetail = {
      ...summary(row),
      content: row.content,
      previous: base ? { number: base.version.number, content: base.content } : null,
      current: pending
        ? storedComparison((await compareWithInForce(store, app.id, policyOf(row))).comparison)
        : null,
      variables: {
        required,
        values: Object.fromEntries(
          required.flatMap((name) => {
            const value = values[name];
            return value === undefined ? [] : [[name, value]];
          }),
        ),
        missing: missingVariables(required, values),
      },
      mayDecide: isContact(privacyContactOf(settings, app), admin),
    };
    return c.json(detail);
  });

  // The version as it would be served to a visitor in a place: Markdown and the structured
  // view. Before approval it is rendered with the values from the settings.
  routes.get("/apps/:app/policy/versions/:number/preview", async (c) => {
    const app = await appOf(c);
    const { store } = c.var;
    const row = await store.getPolicy(app.id, numberOf(c));
    if (!row) throw new HttpProblem("not_found", { detail: "No such policy version." });
    const query = parseInput(PreviewQuerySchema, c.req.query(), "query");
    const settings = await loadSettings(store);
    const jurisdiction = jurisdictionFor(app, query);
    const rendered = servePolicy(row, {
      jurisdiction,
      rights: settings.rightsSections,
      deployment: settings.variables,
      variables: row.version.variables ?? variablesFor(settings, app),
    });
    return c.json(
      rendered.ok
        ? { ok: true, jurisdiction, markdown: rendered.markdown, view: rendered.view }
        : { ok: false, jurisdiction, missing: rendered.missing },
    );
  });

  // The same handlers as the protocol's routes, for the dashboard's own tree.
  routes.post("/apps/:app/policy/authored", (c) => authored(c));
  routes.post("/apps/:app/policy/versions/:number/approve", (c) => approve(c));
  routes.post("/apps/:app/policy/versions/:number/reject", (c) => reject(c));

  return routes;
}
