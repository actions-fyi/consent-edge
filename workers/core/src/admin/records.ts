/**
 * Records in the admin API: event search, a party's consent state and export, inspection of a
 * stored proof of consent, requests with their deadlines, verification of the log, and the
 * record of processing activities.
 */
import {
  AuthError,
  decodeTrace,
  DeclarationIdSchema,
  EVENT_TYPES,
  HashSchema,
  landingWithinButton,
  REQUEST_STATUSES,
  RequestIdSchema,
  subjectApp,
  SubjectSchema,
  TimestampSchema,
  toTimestamp,
  verifyConsentProof,
  verifyConsentReceipt,
  verifyProof,
} from "@consentedge/schema";
import { Hono } from "hono";
import * as v from "valibot";
import { checkCheckpoint } from "../log/checkpoint.ts";
import { checkArchive } from "../archive/archive.ts";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import { parseInput } from "../http/validate.ts";
import { withGateKeys } from "../auth/app-token.ts";
import { publicKeys } from "../auth/signing-key.ts";
import { partyState } from "../consents/state.ts";
import { loadSettings } from "../policy/settings.ts";
import { applyStatus, viewRequest, viewRequests } from "../requests/service.ts";
import { appOf } from "../routes/policy.ts";
import { enqueueDispatch } from "../webhooks/messages.ts";
import { activitiesOf, type Ropa } from "./ropa.ts";
import type { ProofInspection } from "./types.ts";

const count = (max: number) =>
  v.pipe(v.string(), v.regex(/^\d{1,9}$/), v.transform(Number), v.maxValue(max));

const EventQuerySchema = v.object({
  app: v.exactOptional(v.string()),
  subject: v.exactOptional(SubjectSchema),
  /** Events that name this declaration: offered, withdrawn, carried or erased. */
  declaration: v.exactOptional(DeclarationIdSchema),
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

/**
 * Record search, state, export, proof inspection, requests, log verification and the record of
 * processing activities.
 */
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
    const record = await store.getApp(app);
    if (!record) throw new HttpProblem("not_found", { detail: "No such app." });
    const [party, requests] = await Promise.all([
      partyState(store, record, query.subject, c.var.deps.now()),
      store.listRequests({ app, subject: query.subject, limit: 500 }),
    ]);
    const { events, state } = party;
    const proofs = await store.proofsOf(
      app,
      events.filter((event) => event.type === "consent").map((event) => event.id),
    );
    c.header("content-disposition", 'attachment; filename="consentedge-records.json"');
    c.header("cache-control", "no-store");
    return c.json({
      subject: query.subject,
      app,
      exportedAt: toTimestamp(c.var.deps.now()),
      // The consent state against the version in force, with the subject digest.
      state,
      events,
      // The consent records whose proof of consent core holds.
      proofs: [...proofs].toSorted(),
      requests,
    });
  });

  // A stored proof of consent, verified again: the decoded trace, the pressed button with its
  // text and boundaries, the landing point, and the proof of read (protocol §7).
  routes.get("/apps/:app/consents/:id", async (c) => {
    const app = await appOf(c);
    const id = parseInput(HashSchema, c.req.param("id"), "record ID");
    const { store } = c.var;
    const stored = await store.getProof(app.id, id);
    if (!stored) throw new HttpProblem("not_found", { detail: "No such proof." });
    const event =
      (await store.subjectEvents(app.id, stored.subject)).find((entry) => entry.id === id) ?? null;
    const { proof } = stored;
    const verification =
      event?.type === "consent" ? await verifyConsentProof(event, proof) : verifyProof(proof);
    const signer = event?.origin === "core" ? "core" : "gate";
    const receipt: ProofInspection["receipt"] = { verified: false, signer };
    if (event) {
      try {
        if (signer === "core") {
          await verifyConsentReceipt(
            stored.receipt,
            event,
            { keys: await publicKeys(c.env) },
            { issuer: c.var.config.origin },
          );
        } else {
          await withGateKeys(c, app, (keys) =>
            verifyConsentReceipt(stored.receipt, event, keys, { issuer: app.gateOrigin ?? "" }),
          );
        }
        receipt.verified = true;
      } catch (error) {
        if (!(error instanceof AuthError)) throw error;
        receipt.reason = error.code;
      }
    } else {
      receipt.reason = "request_mismatch";
    }
    const inspection: ProofInspection = {
      id,
      event,
      proof,
      verification: verification.ok ? { ok: true } : { ok: false, failures: verification.failures },
      receipt,
      trace: decodeTrace(proof.trace) ?? [],
      button: proof.button,
      landing: proof.landing,
      landingWithinButton:
        proof.landing === null ? null : landingWithinButton(proof.button.rect, proof.landing),
      read: {
        endReached: proof.endReached,
        policyEnd: proof.policyEnd,
        maxScrollY: proof.summary.maxScrollY,
        viewportHeight: proof.viewport.height,
      },
    };
    return c.json(inspection);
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
      requests: await viewRequests(c.var.store, requests, now),
      overdue: overdue.length,
    });
  });

  routes.get("/requests/:id", async (c) => {
    const id = parseInput(RequestIdSchema, c.req.param("id"), "request ID");
    const request = await c.var.store.getRequest(id);
    if (!request) throw new HttpProblem("not_found", { detail: "No such request." });
    const [view] = await viewRequests(c.var.store, [request], c.var.deps.now());
    return c.json({ request: view });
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

  // For requests fulfilled by hand, e.g. when the app implements no endpoints. An erasure with
  // open deletion tasks stays in progress until they are done (protocol §7).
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
        origin: c.var.config.origin,
      },
      request,
      { status: "completed" },
    );
    const [view] = await viewRequests(c.var.store, [updated], now);
    return c.json({ request: view });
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
      privacyContact: settings.privacyContact,
      variables: settings.variables,
      policies: [],
      activities: [],
    };
    for (const app of apps) {
      const inForce = await store.policyInForce(app.id);
      if (!inForce) continue;
      const { number, root, effectiveAt } = inForce.version;
      ropa.policies.push({ app: app.id, number, root, effectiveAt });
      ropa.activities.push(...activitiesOf(inForce));
    }
    return c.json(ropa);
  });

  return routes;
}
