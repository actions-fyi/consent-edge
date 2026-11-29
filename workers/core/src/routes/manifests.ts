/**
 * Manifests, approval and request status (protocol §10, "Manifests" and "Endpoints the app
 * implements").
 */
import {
  HashSchema,
  ManifestBaseResponseSchema,
  ManifestCurrentResponseSchema,
  RequestIdSchema,
  RequestStatusReportSchema,
  ROUTES,
  toTimestamp,
} from "@consentedge/schema";
import type {
  ManifestBaseResponse,
  ManifestCurrentResponse,
  PolicyVersionApproveResponse,
  PublishedPolicyVersion,
  PublishedPolicyVersionsResponse,
  RequestStatusReportResponse,
} from "@consentedge/schema";
import { Hono } from "hono";
import * as v from "valibot";
import { requireAdmin } from "../auth/admin.ts";
import { requireApp } from "../auth/app-token.ts";
import { requireCi, requireCiOrApp } from "../auth/ci.ts";
import { documentStates } from "../entitlements/documents.ts";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import { jsonBody, parseInput } from "../http/validate.ts";
import { approveVersion } from "../policy/lifecycle.ts";
import { changeBase, submitManifest, toRecord } from "../policy/submit.ts";
import { applyStatus, viewRequest } from "../requests/service.ts";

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
    const { store } = c.var;
    const [enabled, revisions] = await Promise.all([
      store.enabledPurposes(record.manifest.purposes.map((purpose) => purpose.id)),
      store.publishedRevisions(record.app),
    ]);
    const response: ManifestCurrentResponse = {
      manifest: record.manifest,
      hash: record.hash,
      publishedAt: record.publishedAt,
      // What the app needs to decide as core does: the deployment's switches and skew window.
      deployment: {
        enabledPurposes: record.manifest.purposes
          .map((purpose) => purpose.id)
          .filter((id) => enabled.has(id)),
        skewWindowSeconds: Math.round(c.var.config.skewWindowMs / 1000),
      },
      revisions: v.parse(ManifestCurrentResponseSchema.entries.revisions, revisions),
    };
    return c.json(response);
  });

  // What the next submission is compared with, so that a check judges a change as core will.
  routes.get(ROUTES.manifestBase.path, requireCiOrApp(), async (c) => {
    const app = c.req.param("app");
    const { store } = c.var;
    const [base, published, revisions] = await Promise.all([
      changeBase(store, app, c.var.deps.now()),
      store.getPublishedManifest(app),
      store.publishedRevisions(app),
    ]);
    const response: ManifestBaseResponse = {
      manifest: base.manifest?.manifest ?? null,
      hash: base.manifest?.hash ?? null,
      inForce: base.manifest === null || base.manifest.hash === published?.hash,
      revisions: v.parse(ManifestBaseResponseSchema.entries.revisions, revisions),
    };
    return c.json(response);
  });

  // What the `policy.published` webhooks announced, for an app that missed one.
  routes.get(ROUTES.policyVersions.path, requireCiOrApp(), async (c) => {
    const published = await c.var.store.listPolicyVersions(c.req.param("app"), {
      state: "published",
    });
    const documents = documentStates(published);
    // Sorted by effective date: the last one per document, locale and region is in force.
    const inForce = new Map<string, PublishedPolicyVersion>();
    for (const row of published) {
      const { document, locale, region, manifest, effectiveAt } = row.version;
      inForce.set(`${document}\n${locale}\n${region}`, {
        policy: row.id,
        document,
        locale,
        region,
        revision: row.revision,
        manifest,
        effectiveAt,
        tier: row.tier,
        noticeFrom: documents.get(document)?.noticeFrom ?? effectiveAt,
      });
    }
    const response: PublishedPolicyVersionsResponse = { policyVersions: [...inForce.values()] };
    return c.json(response);
  });

  routes.post(ROUTES.policyVersionApprove.path, requireAdmin(), async (c) => {
    const id = parseInput(HashSchema, c.req.param("id"), "policy version ID");
    const row = await approveVersion(c.var.store, id, c.var.admin, c.var.deps.now());
    const response: PolicyVersionApproveResponse = {
      ...toRecord(row),
      approvedAt: row.approvedAt ?? "",
    };
    return c.json(response);
  });

  routes.post(ROUTES.requestStatus.path, requireApp(), async (c) => {
    const id = parseInput(RequestIdSchema, c.req.param("id"), "request ID");
    const report = parseInput(RequestStatusReportSchema, await jsonBody(c), "status report");
    const request = await c.var.store.getRequest(id);
    // Another app's request is as unknown to the caller as one that does not exist.
    if (!request || request.app !== c.var.caller.app.id) {
      throw new HttpProblem("not_found", { detail: "No such request." });
    }
    const now = c.var.deps.now();
    // The report names the ID under which the app tracks the request. Core keeps it if the
    // hand-over has not stored one yet, so that it can ask the app later (for a download link).
    const known =
      request.appRequestId === null
        ? ((await c.var.store.updateRequest(id, {
            appRequestId: report.id,
            updatedAt: toTimestamp(now),
          })) ?? request)
        : request;
    const updated = await applyStatus(
      {
        store: c.var.store,
        queue: c.env.WEBHOOK_QUEUE,
        now,
        skewWindowMs: c.var.config.skewWindowMs,
        origin: c.var.config.origin,
      },
      known,
      report,
    );
    const view = viewRequest(updated, now);
    const response: RequestStatusReportResponse = {
      id: view.id,
      kind: view.kind,
      status: view.status,
      deadline: view.deadline,
      completedAt: view.completedAt,
    };
    return c.json(response);
  });

  return routes;
}
