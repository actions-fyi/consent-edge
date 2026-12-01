/**
 * What the middleware reported, in the admin API (protocol §12): findings (cookies, storage
 * keys, scripts and hosts that the declarations do not allow), drift and Content-Security-Policy
 * violations. A finding carries what a later lookup in a catalogue of declaration templates
 * needs: its kind, the name or pattern, the host, and where it was seen.
 */
import {
  DRIFT_KINDS,
  FINDING_KINDS,
  FINDING_SOURCES,
  FindingSchema,
  HashSchema,
} from "@consentedge/schema";
import { Hono } from "hono";
import * as v from "valibot";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import { parseInput } from "../http/validate.ts";

/** The decisions a finding can carry, as the protocol's schema lists them (protocol §12). */
const decision = FindingSchema.entries.decision;

const limit = v.pipe(v.string(), v.regex(/^\d{1,4}$/), v.transform(Number), v.maxValue(1000));

const FindingQuerySchema = v.object({
  app: v.exactOptional(v.string()),
  kind: v.exactOptional(v.picklist(FINDING_KINDS)),
  decision: v.exactOptional(decision),
  /** Where it was seen: `csp` is what browsers reported, which nobody verified. */
  source: v.exactOptional(v.picklist(FINDING_SOURCES)),
  limit: v.exactOptional(limit),
});

const FindingDismissSchema = v.object({
  app: v.string(),
  source: v.exactOptional(v.picklist(FINDING_SOURCES)),
  decision: v.exactOptional(decision),
});

const DriftQuerySchema = v.object({
  app: v.exactOptional(v.string()),
  kind: v.exactOptional(v.picklist(DRIFT_KINDS)),
  limit: v.exactOptional(limit),
});

const CspQuerySchema = v.object({
  app: v.exactOptional(v.string()),
  limit: v.exactOptional(limit),
});

/** Findings, drift reports and Content-Security-Policy violations. */
export function reportAdminRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  routes.get("/findings", async (c) => {
    const query = parseInput(FindingQuerySchema, c.req.query(), "query");
    return c.json({ findings: await c.var.store.listFindings(query) });
  });

  // Dismisses the findings of an app at once: all of them, or those of one source or decision.
  // What browsers report (`source=csp`) is unverified and can be invented by anybody.
  routes.delete("/findings", async (c) => {
    const query = parseInput(FindingDismissSchema, c.req.query(), "query");
    return c.json({ removed: await c.var.store.deleteFindings(query) });
  });

  // Removes a finding that was dealt with. It comes back when the middleware sees it again.
  routes.delete("/findings/:key", async (c) => {
    const key = parseInput(HashSchema, c.req.param("key"), "key");
    if (!(await c.var.store.deleteFinding(key))) {
      throw new HttpProblem("not_found", { detail: "No such finding." });
    }
    return c.body(null, 204);
  });

  routes.get("/drift", async (c) => {
    const query = parseInput(DriftQuerySchema, c.req.query(), "query");
    return c.json({ reports: await c.var.store.listDrift(query) });
  });

  routes.delete("/drift/:key", async (c) => {
    const key = parseInput(HashSchema, c.req.param("key"), "key");
    if (!(await c.var.store.deleteDrift(key))) {
      throw new HttpProblem("not_found", { detail: "No such drift report." });
    }
    return c.body(null, 204);
  });

  routes.get("/csp-violations", async (c) => {
    const query = parseInput(CspQuerySchema, c.req.query(), "query");
    return c.json({ violations: await c.var.store.listCspViolations(query) });
  });

  return routes;
}
