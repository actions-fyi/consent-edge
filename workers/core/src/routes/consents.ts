/**
 * The consent endpoints (protocol §7, §11): recording a consent with its proof and receipt,
 * reading a proof, reading a party's consent state, and identity merge.
 */
import {
  ConsentRequestSchema,
  HashSchema,
  MergeRequestSchema,
  ROUTES,
  subjectApp,
  SubjectSchema,
} from "@consentedge/schema";
import type { ConsentProofResponse, ConsentStateResponse } from "@consentedge/schema";
import { Hono, type Context } from "hono";
import { requireAdmin } from "../auth/admin.ts";
import { requireCaller, withGateKeys } from "../auth/app-token.ts";
import { mergeIdentities } from "../consents/merge.ts";
import { recordConsent, type ConsentContext, type ReceiptCheck } from "../consents/record.ts";
import { partyState } from "../consents/state.ts";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import { jsonBody, parseInput } from "../http/validate.ts";
import type { AppRecord } from "../store/index.ts";
import { appOf } from "./policy.ts";

/** What recording a consent needs, from a request. */
export function consentContext(c: Context<CoreEnv>): ConsentContext {
  return {
    store: c.var.store,
    queue: c.env.WEBHOOK_QUEUE,
    now: c.var.deps.now(),
    skewWindowMs: c.var.config.skewWindowMs,
    origin: c.var.config.origin,
  };
}

/** How a receipt of the middleware in front of an app is checked. */
export function gateReceipt(c: Context<CoreEnv>, app: AppRecord): ReceiptCheck {
  return {
    withKeys: (run) => withGateKeys(c, app, run),
    // `requireCaller("gate")` verified the token against this origin's keys: it is set.
    issuer: app.gateOrigin ?? "",
    origin: "gate",
  };
}

/**
 * Answers `forbidden` unless the subject is one the app may see: its own persons and
 * organisations, and devices (which name no app; core keeps them per app).
 */
export function assertOwnSubject(app: string, subject: string): void {
  const owner = subjectApp(subject);
  if (owner !== undefined && owner !== app) {
    throw new HttpProblem("forbidden", {
      detail: "The subject belongs to another app.",
      extensions: { code: "foreign_app" },
    });
  }
}

/** The consent endpoints of the protocol. */
export function consentRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  routes.post(ROUTES.consents.path, requireCaller("gate"), async (c) => {
    const input = parseInput(ConsentRequestSchema, await jsonBody(c), "consent");
    const { app } = c.var.caller;
    if (input.event.type !== "consent") throw new HttpProblem("invalid_request");
    const response = await recordConsent(
      consentContext(c),
      app,
      { event: input.event, proof: input.proof, receipt: input.receipt },
      gateReceipt(c, app),
    );
    return c.json(response, response.status === "stored" ? 201 : 200);
  });

  routes.get(ROUTES.consentProof.path, requireAdmin(), async (c) => {
    const app = await appOf(c);
    const id = parseInput(HashSchema, c.req.param("id"), "record ID");
    const proof = await c.var.store.getProof(app.id, id);
    if (!proof) throw new HttpProblem("not_found", { detail: "No such proof." });
    const response: ConsentProofResponse = { id, proof: proof.proof, receipt: proof.receipt };
    c.header("cache-control", "no-store");
    return c.json(response);
  });

  routes.get(ROUTES.consentState.path, requireCaller("gate", "app"), async (c) => {
    const { app } = c.var.caller;
    const subject = parseInput(SubjectSchema, c.req.param("subject"), "subject");
    assertOwnSubject(app.id, subject);
    const { state } = await partyState(c.var.store, app, subject, c.var.deps.now());
    const response: ConsentStateResponse = state;
    return c.json(response);
  });

  routes.post(ROUTES.merges.path, requireCaller("gate"), async (c) => {
    const input = parseInput(MergeRequestSchema, await jsonBody(c), "merge");
    const { app } = c.var.caller;
    assertOwnSubject(app.id, input.account);
    const response = await mergeIdentities(consentContext(c), app, input, gateReceipt(c, app));
    return c.json(response);
  });

  return routes;
}
