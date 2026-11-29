/**
 * The synchronisation endpoints (protocol §7), scoped to the calling app.
 */
import {
  BucketParamSchema,
  hashString,
  ROUTES,
  rootDigest,
  subjectApp,
  SubjectSchema,
} from "@consentedge/schema";
import type {
  SubjectEventsResponse,
  SyncBucketResponse,
  SyncRootResponse,
} from "@consentedge/schema";
import { Hono } from "hono";
import { requireApp } from "../auth/app-token.ts";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import { parseInput } from "../http/validate.ts";

/**
 * Answers `forbidden` unless the subject is one the app may see: its own persons and
 * organisations, and devices (which have no app; core keeps them per app).
 */
export function assertOwnSubject(app: string, subject: string): void {
  const owner = subjectApp(subject);
  if (owner !== undefined && owner !== app) {
    throw new HttpProblem("forbidden", { detail: "The subject belongs to another app." });
  }
}

/** Sync for app servers: root, bucket, and a subject's events. */
export function syncRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();
  routes.use("/v1/sync/*", requireApp());
  routes.use("/v1/subjects/*", requireApp());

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
