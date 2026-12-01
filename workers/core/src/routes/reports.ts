/**
 * The endpoints the middleware reports to after responses (protocol §11, §12), and the status
 * report of a data-subject request by the app.
 */
import {
  CspReportsRequestSchema,
  DriftRequestSchema,
  FindingsRequestSchema,
  RequestIdSchema,
  RequestStatusReportSchema,
  ROUTES,
} from "@consentedge/schema";
import type { ReportResponse, RequestStatusReportResponse } from "@consentedge/schema";
import { Hono } from "hono";
import { requireCaller } from "../auth/app-token.ts";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import { jsonBody, parseInput } from "../http/validate.ts";
import { recordCspReports, recordDrift, recordFindings } from "../reports/intake.ts";
import { applyStatus } from "../requests/service.ts";

/** Findings, drift, Content-Security-Policy reports, and request status. */
export function reportRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  routes.post(ROUTES.findings.path, requireCaller("gate"), async (c) => {
    const input = parseInput(FindingsRequestSchema, await jsonBody(c), "report");
    const accepted = await recordFindings(c.var.store, c.var.caller.app.id, input.findings);
    const response: ReportResponse = { accepted };
    return c.json(response, 202);
  });

  routes.post(ROUTES.drift.path, requireCaller("gate"), async (c) => {
    const input = parseInput(DriftRequestSchema, await jsonBody(c), "report");
    const accepted = await recordDrift(c.var.store, c.var.caller.app.id, input.reports);
    const response: ReportResponse = { accepted };
    return c.json(response, 202);
  });

  routes.post(ROUTES.cspReports.path, requireCaller("gate"), async (c) => {
    const input = parseInput(CspReportsRequestSchema, await jsonBody(c), "report");
    const accepted = await recordCspReports(
      c.var.store,
      c.var.caller.app.id,
      input.reports,
      input.receivedAt,
    );
    const response: ReportResponse = { accepted };
    return c.json(response, 202);
  });

  // The app reports where a request stands. Core also asks the app, so a lost report is caught up.
  routes.post(ROUTES.requestStatus.path, requireCaller("app"), async (c) => {
    const id = parseInput(RequestIdSchema, c.req.param("id"), "request ID");
    const report = parseInput(RequestStatusReportSchema, await jsonBody(c), "status");
    const request = await c.var.store.getRequest(id);
    if (!request || request.app !== c.var.caller.app.id) {
      throw new HttpProblem("not_found", { detail: "No such request." });
    }
    if (report.kind !== request.kind) {
      throw new HttpProblem("conflict", {
        detail: "The report is for a request of another kind.",
        extensions: { code: "kind_mismatch" },
      });
    }
    const updated = await applyStatus(
      {
        store: c.var.store,
        queue: c.env.WEBHOOK_QUEUE,
        now: c.var.deps.now(),
        origin: c.var.config.origin,
      },
      request,
      report,
    );
    const { open } = await c.var.store.countDeletionTasks({ request: updated.id });
    const response: RequestStatusReportResponse = {
      id: updated.id,
      kind: updated.kind,
      status: updated.status,
      deadline: updated.deadline,
      completedAt: updated.completedAt,
      openTasks: open,
    };
    return c.json(response);
  });

  return routes;
}
