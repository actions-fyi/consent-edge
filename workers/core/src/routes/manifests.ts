/**
 * Manifests, approval and request status (protocol §10, "Manifests" and "Endpoints the app
 * implements").
 */
import {
  HashSchema,
  RequestIdSchema,
  RequestStatusResponseSchema,
  ROUTES,
} from "@consentedge/schema";
import type { ManifestCurrentResponse, PolicyVersionApproveResponse } from "@consentedge/schema";
import { Hono } from "hono";
import { requireAdmin } from "../auth/admin.ts";
import { requireApp } from "../auth/app-token.ts";
import { requireCi, requireCiOrApp } from "../auth/ci.ts";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import { jsonBody, parseInput } from "../http/validate.ts";
import { approveVersion } from "../policy/lifecycle.ts";
import { submitManifest, toRecord } from "../policy/submit.ts";
import { applyStatus, viewRequest } from "../requests/service.ts";

/** The path on which an app reports the status of a request it works on. */
export const REQUEST_STATUS_PATH = "/v1/requests/:id/status";

/** Manifest submission for CI, the published manifest, approval, and status reports of apps. */
export function manifestRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  routes.post(ROUTES.manifestSubmit.path, requireCi(), async (c) => {
    const { response, created } = await submitManifest(
      c.var.store,
      c.req.param("app"),
      await jsonBody(c),
      c.var.deps.now(),
    );
    return c.json(response, created ? 201 : 200);
  });

  routes.get(ROUTES.manifestCurrent.path, requireCiOrApp(), async (c) => {
    const record = await c.var.store.getPublishedManifest(c.req.param("app"));
    if (!record?.publishedAt) {
      throw new HttpProblem("not_found", { detail: "The app has no published manifest." });
    }
    const response: ManifestCurrentResponse = {
      manifest: record.manifest,
      hash: record.hash,
      publishedAt: record.publishedAt,
    };
    return c.json(response);
  });

  routes.post(ROUTES.policyVersionApprove.path, requireAdmin(), async (c) => {
    const id = parseInput(HashSchema, c.req.param("id"), "policy version ID");
    const row = await approveVersion(c.var.store, id, c.var.admin.identity, c.var.deps.now());
    const response: PolicyVersionApproveResponse = {
      ...toRecord(row),
      approvedAt: row.approvedAt ?? "",
    };
    return c.json(response);
  });

  routes.post(REQUEST_STATUS_PATH, requireApp(), async (c) => {
    const id = parseInput(RequestIdSchema, c.req.param("id"), "request ID");
    const report = parseInput(RequestStatusResponseSchema, await jsonBody(c), "status report");
    const request = await c.var.store.getRequest(id);
    // Another app's request is as unknown to the caller as one that does not exist.
    if (!request || request.app !== c.var.caller.app.id) {
      throw new HttpProblem("not_found", { detail: "No such request." });
    }
    const now = c.var.deps.now();
    const updated = await applyStatus(
      {
        store: c.var.store,
        queue: c.env.WEBHOOK_QUEUE,
        now,
        skewWindowMs: c.var.config.skewWindowMs,
        origin: c.var.config.origin,
      },
      request,
      report,
    );
    const { id: requestId, kind, status, deadline, completedAt } = viewRequest(updated, now);
    return c.json({ id: requestId, kind, status, deadline, completedAt });
  });

  return routes;
}
