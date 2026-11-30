/**
 * The synchronisation endpoints (protocol §9), scoped to the calling app.
 */
import {
  BucketParamSchema,
  hashString,
  ROUTES,
  rootDigest,
  SubjectSchema,
} from "@consentedge/schema";
import type {
  SubjectEventsResponse,
  SyncBucketResponse,
  SyncRootResponse,
} from "@consentedge/schema";
import { Hono } from "hono";
import { requireCaller } from "../auth/app-token.ts";
import { assertOwnSubject } from "./consents.ts";
import type { CoreEnv } from "../env.ts";
import { parseInput } from "../http/validate.ts";

/** Sync for app servers: root, bucket, and a subject's events. */
export function syncRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();
  routes.use("/v1/sync/*", requireCaller("app"));
  routes.use("/v1/subjects/*", requireCaller("app"));

  routes.get(ROUTES.syncRoot.path, async (c) => {
    const buckets = await c.var.store.bucketDigests(c.var.caller.app.id);
    const response: SyncRootResponse = { root: await rootDigest(buckets), buckets };
    return c.json(response);
  });

  routes.get(ROUTES.syncBucket.path, async (c) => {
    const bucket = parseInput(BucketParamSchema, c.req.param("n"), "bucket number");
    const content = await c.var.store.bucket(c.var.caller.app.id, bucket);
    const response: SyncBucketResponse = { bucket, ...content };
    return c.json(response);
  });

  routes.get(ROUTES.subjectEvents.path, async (c) => {
    const app = c.var.caller.app.id;
    const subject = parseInput(SubjectSchema, c.req.param("subject"), "subject");
    assertOwnSubject(app, subject);
    const [events, digest] = await Promise.all([
      c.var.store.subjectEvents(app, subject),
      c.var.store.subjectDigest(app, subject),
    ]);
    // A subject core has no events for is not an error: the caller is about to send them.
    const response: SubjectEventsResponse = {
      subject,
      digest: digest ?? (await hashString("")),
      events,
    };
    return c.json(response);
  });

  return routes;
}
