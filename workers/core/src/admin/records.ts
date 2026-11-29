/**
 * Records in the admin API: event search, a subject's export, requests with their deadlines,
 * verification of the log, and the record of processing activities (scope: "Admin dashboard:
 * setup, approvals, records, export"; legal rules R1, R2).
 */
import {
  EVENT_TYPES,
  PurposeIdSchema,
  REQUEST_STATUSES,
  RequestIdSchema,
  subjectApp,
  SubjectSchema,
  TimestampSchema,
  toTimestamp,
} from "@consentedge/schema";
import { Hono } from "hono";
import * as v from "valibot";
import { checkCheckpoint } from "../log/checkpoint.ts";
import { checkArchive } from "../archive/archive.ts";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import { parseInput } from "../http/validate.ts";
import { loadSettings } from "../policy/settings.ts";
import { applyStatus, viewRequest } from "../requests/service.ts";
import { enqueueDispatch } from "../webhooks/messages.ts";
import { activitiesOf, controllerOf, type Ropa } from "./ropa.ts";

const count = (max: number) =>
  v.pipe(v.string(), v.regex(/^\d{1,9}$/), v.transform(Number), v.maxValue(max));

const EventQuerySchema = v.object({
  app: v.exactOptional(v.string()),
  subject: v.exactOptional(SubjectSchema),
  purpose: v.exactOptional(PurposeIdSchema),
  type: v.exactOptional(v.picklist(EVENT_TYPES)),
  from: v.exactOptional(TimestampSchema),
  to: v.exactOptional(TimestampSchema),
  /** The `next` of the previous page. */
  cursor: v.exactOptional(count(Number.MAX_SAFE_INTEGER)),
  limit: v.exactOptional(count(500)),
});

const ExportQuerySchema = v.object({ subject: SubjectSchema, app: v.exactOptional(v.string()) });

const RequestQuerySchema = v.object({
  app: v.exactOptional(v.string()),
  subject: v.exactOptional(SubjectSchema),
  status: v.exactOptional(v.picklist(REQUEST_STATUSES)),
  /** `open=1`: not completed. `overdue=1`: not completed and past the deadline. */
  open: v.exactOptional(v.picklist(["1", "true"])),
  overdue: v.exactOptional(v.picklist(["1", "true"])),
  limit: v.exactOptional(count(500)),
});

const VerifyQuerySchema = v.object({
  after: v.exactOptional(count(Number.MAX_SAFE_INTEGER)),
  limit: v.exactOptional(count(5000)),
  /** `archive=deep` also reads and verifies the archive objects. */
  archive: v.exactOptional(v.picklist(["deep"])),
});

/** Record search, export, requests, log verification and the record of processing activities. */
export function recordAdminRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  routes.get("/events", async (c) => {
    const query = parseInput(EventQuerySchema, c.req.query(), "query");
    const { cursor, ...filter } = query;
    const page = await c.var.store.searchEvents({
      ...filter,
      ...(cursor === undefined ? {} : { after: cursor }),
    });
    return c.json(page);
  });

  routes.get("/export", async (c) => {
    const query = parseInput(ExportQuerySchema, c.req.query(), "query");
    const app = query.app ?? subjectApp(query.subject);
    if (app === undefined) {
      throw new HttpProblem("invalid_request", {
        detail: "A device subject belongs to no app: name the app.",
      });
    }
    const { store } = c.var;
    const [events, grants, digest, requests] = await Promise.all([
      store.subjectEvents(app, query.subject),
      store.getGrants(app, query.subject),
      store.subjectDigest(app, query.subject),
      store.listRequests({ app, subject: query.subject, limit: 500 }),
    ]);
    c.header("content-disposition", 'attachment; filename="consentedge-records.json"');
    c.header("cache-control", "no-store");
    return c.json({
      subject: query.subject,
      app,
      exportedAt: toTimestamp(c.var.deps.now()),
      digest,
      events,
      grants,
      requests,
    });
  });

  routes.get("/requests", async (c) => {
    const query = parseInput(RequestQuerySchema, c.req.query(), "query");
    const now = c.var.deps.now();
    const requests = await c.var.store.listRequests({
      ...(query.app === undefined ? {} : { app: query.app }),
      ...(query.subject === undefined ? {} : { subject: query.subject }),
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.open === undefined ? {} : { open: true }),
      ...(query.overdue === undefined ? {} : { overdueAt: toTimestamp(now) }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
    });
    const overdue = await c.var.store.listRequests({ overdueAt: toTimestamp(now), limit: 500 });
    return c.json({
      requests: requests.map((request) => viewRequest(request, now)),
      overdue: overdue.length,
    });
  });

  routes.get("/requests/:id", async (c) => {
    const id = parseInput(RequestIdSchema, c.req.param("id"), "request ID");
    const request = await c.var.store.getRequest(id);
    if (!request) throw new HttpProblem("not_found", { detail: "No such request." });
    return c.json({ request: viewRequest(request, c.var.deps.now()) });
  });

  // Hands the request to the app once more, e.g. after its endpoint was fixed.
  routes.post("/requests/:id/retry", async (c) => {
    const id = parseInput(RequestIdSchema, c.req.param("id"), "request ID");
    const now = c.var.deps.now();
    const request = await c.var.store.updateRequest(
      id,
      { status: "pending", updatedAt: toTimestamp(now) },
      ["pending", "failed"],
    );
    if (!request) {
      throw new HttpProblem("conflict", {
        detail: "Only a pending or failed request can be handed over again.",
      });
    }
    await enqueueDispatch(c.env.WEBHOOK_QUEUE, id, c.var.config.origin);
    return c.json({ request: viewRequest(request, now) }, 202);
  });

  // For requests fulfilled by hand, e.g. when the app implements no endpoints.
  routes.post("/requests/:id/complete", async (c) => {
    const id = parseInput(RequestIdSchema, c.req.param("id"), "request ID");
    const request = await c.var.store.getRequest(id);
    if (!request) throw new HttpProblem("not_found", { detail: "No such request." });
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
      { status: "completed" },
    );
    return c.json({ request: viewRequest(updated, now) });
  });

  routes.get("/log/verify", async (c) => {
    const query = parseInput(VerifyQuerySchema, c.req.query(), "query");
    const { store } = c.var;
    const [verification, head, archive, checkpoint] = await Promise.all([
      store.verifyLog({
        ...(query.after === undefined ? {} : { after: query.after }),
        ...(query.limit === undefined ? {} : { limit: query.limit }),
      }),
      store.logHead(),
      checkArchive(store, c.env.ARCHIVE, query.archive === "deep"),
      checkCheckpoint(store, c.env.ARCHIVE, c.env),
    ]);
    return c.json({ verification, head, archive, checkpoint });
  });

  routes.get("/ropa", async (c) => {
    const { store } = c.var;
    const only = c.req.query("app");
    const apps = (await store.listApps()).filter((app) => only === undefined || app.id === only);
    const settings = await loadSettings(store);
    const ropa: Ropa = {
      generatedAt: toTimestamp(c.var.deps.now()),
      controller: controllerOf(settings.variables),
      privacyContact: settings.privacyContact,
      manifests: [],
      activities: [],
    };
    for (const app of apps) {
      const record = await store.getPublishedManifest(app.id);
      if (!record) continue;
      const enabled = await store.enabledPurposes(record.manifest.purposes.map((p) => p.id));
      ropa.manifests.push({ app: app.id, hash: record.hash, publishedAt: record.publishedAt });
      ropa.activities.push(...activitiesOf(record.manifest, enabled));
    }
    return c.json(ropa);
  });

  return routes;
}
