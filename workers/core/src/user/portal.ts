/**
 * What the privacy portal shows and records for a signed-in party (protocol §7, §8): its choices
 * per declaration, grouped by category with the text of each block, explicit grants, and
 * withdrawals.
 */
import {
  canConsent,
  deletionGuidance,
  EventSchema,
  gpcRefused,
  gpcSignal,
  hashProof,
  jurisdictionCode,
  matchesJurisdiction,
  recordRefusal,
  signConsentReceipt,
  subjectKind,
  timestampMs,
  toTimestamp,
} from "@consentedge/schema";
import type {
  ConsentEvent,
  ConsentProof,
  ConsentState,
  DeletionGuidance,
  Jurisdiction,
  StoredEvent,
} from "@consentedge/schema";
import type { Context } from "hono";
import * as v from "valibot";
import { publicKeys, signingKey } from "../auth/signing-key.ts";
import { recordConsent, type ConsentContext } from "../consents/record.ts";
import { partyState } from "../consents/state.ts";
import type { CoreEnv, UserCaller } from "../env.ts";
import { recordCoreEvent } from "../events/core-events.ts";
import { knownDeclarations } from "../events/intake.ts";
import { HttpProblem } from "../http/problem.ts";
import { loadSettings } from "../policy/settings.ts";
import { jurisdictionFor, servePolicy } from "../policy/serve.ts";
import type { PolicyRow, Store } from "../store/index.ts";
import type { ChoicesView } from "./types.ts";

export type { ChoicesView } from "./types.ts";

/** Where the visitor is and whether the browser sends the Global Privacy Control signal. */
export interface Visit {
  jurisdiction: Jurisdiction;
  gpc: boolean;
}

/**
 * The jurisdiction of the request, from Cloudflare's location data, by the regional rules chosen
 * for the app's site (protocol §8). Nothing of it is kept but the region code in records.
 */
export function visitOf(c: Context<CoreEnv>, user: UserCaller): Visit {
  const cf = (c.req.raw as { cf?: { country?: unknown; regionCode?: unknown } }).cf;
  return {
    jurisdiction: jurisdictionFor(user.app, {
      country: typeof cf?.country === "string" ? cf.country : undefined,
      region: typeof cf?.regionCode === "string" ? cf.regionCode : undefined,
    }),
    gpc: gpcSignal(c.req.raw.headers),
  };
}

/** True when the session's actor may consent for the session's party. */
export function mayConsent(user: UserCaller): boolean {
  const kind = subjectKind(user.claims.sbj);
  if (!user.claims.auth.includes("consent.manage")) return false;
  return kind === "organisation" || (kind === "person" && user.claims.sbj === user.claims.sub);
}

/** The declarations Global Privacy Control refuses for the party on this visit. */
function refusedBy(visit: Visit, inForce: PolicyRow, state: ConsentState): string[] {
  return gpcRefused({
    signal: visit.gpc,
    jurisdiction: visit.jurisdiction,
    declarations: inForce.version.declarations,
    categories: inForce.version.categories,
    grants: state.grants,
  });
}

/** Builds the portal's view of the party's choices. */
export async function choicesView(
  store: Store,
  user: UserCaller,
  visit: Visit,
  now: number,
): Promise<ChoicesView> {
  const { app, claims } = user;
  const { state, inForce } = await partyState(store, app, claims.sbj, now);
  const view: ChoicesView = {
    app: app.id,
    subject: claims.sbj,
    actor: claims.sub,
    mayConsent: mayConsent(user),
    jurisdiction: visit.jurisdiction,
    gpc: visit.gpc,
    policy: null,
    state,
    categories: [],
    missing: [],
  };
  if (!inForce) return view;
  const { version } = inForce;
  view.policy = {
    number: version.number,
    locale: version.locale,
    effectiveAt: version.effectiveAt,
  };
  const settings = await loadSettings(store);
  const rendered = servePolicy(inForce, {
    jurisdiction: visit.jurisdiction,
    party: { choices: state.grants, refused: refusedBy(visit, inForce, state) },
    rights: settings.rightsSections,
    deployment: settings.variables,
  });
  if (!rendered.ok) {
    view.missing = rendered.missing;
    return view;
  }
  const kind = subjectKind(claims.sbj);
  view.categories = rendered.view.categories.map((category) => ({
    id: category.id,
    base: category.base,
    label: category.label,
    declarations: category.declarations.map((declaration) =>
      Object.assign(declaration, {
        canChoose:
          declaration.optional && kind !== undefined && canConsent(declaration.owner, kind),
      }),
    ),
  }));
  return view;
}

/**
 * What is left for the user to do after a withdrawal or an erasure request (protocol §12,
 * "Deletion guidance"): the deletion rules of the method `user` of the declarations concerned,
 * from the policy version in force. `scope` lists the declarations withdrawn; `"all"` stands
 * for an erasure of everything. Empty when no version is in force.
 */
export async function guidanceFor(
  store: Pick<Store, "policyInForce">,
  app: string,
  scope: readonly string[] | "all",
): Promise<DeletionGuidance[]> {
  const inForce = await store.policyInForce(app);
  return inForce ? deletionGuidance(inForce.version.declarations, scope) : [];
}

function refused(code: string, detail: string): HttpProblem {
  return new HttpProblem("invalid_event", { detail, extensions: { code } });
}

/** What the portal needs to record for a session. */
export interface PortalContext extends ConsentContext {
  env: Pick<Env, "SIGNING_KEY" | "RETIRED_PUBLIC_KEYS">;
  /** Core's origin: the issuer of the receipt. */
  origin: string;
}

/**
 * Records an explicit grant from the portal (protocol §7): one `consent` record of origin `core`
 * for the version in force that offers, presents and grants exactly the declarations the party
 * switched on. A consent given here needs a proof like any other: the portal's page records it
 * (`surface: "portal"`, button `confirm`), and core signs the receipt itself.
 *
 * A declaration the Global Privacy Control signal refuses can be granted here: the record keeps
 * that the signal was set (`context.gpc`), and the grant then stands against the signal
 * (protocol §8). Answers `invalid_event` with a `code` for a declaration that is unknown,
 * required, not available in the jurisdiction, or not the party's kind to consent to.
 */
export async function grantFromPortal(
  context: PortalContext,
  user: UserCaller,
  visit: Visit,
  declarations: readonly string[],
  proof: ConsentProof,
) {
  const { app, claims } = user;
  const inForce = await context.store.policyInForce(app.id);
  if (!inForce) {
    throw new HttpProblem("conflict", {
      detail: "The app has no policy version in force.",
      extensions: { code: "no_policy_in_force" },
    });
  }
  if (proof.surface !== "portal" || proof.button.id !== "confirm") {
    throw new HttpProblem("invalid_proof", {
      detail: "The proof is not one of the privacy portal.",
      extensions: { code: "proof", failures: ["wrong_surface"] },
    });
  }
  const offered: ConsentEvent["offered"] = {};
  for (const id of declarations) {
    const declaration = inForce.version.declarations.find((entry) => entry.id === id);
    if (!declaration) throw refused("unknown_declaration", "No such declaration.");
    if (!matchesJurisdiction(declaration.jurisdiction, visit.jurisdiction)) {
      throw refused("not_in_jurisdiction", "The declaration is not available here.");
    }
    offered[id] = { revision: declaration.revision, block: declaration.block };
  }
  const region = jurisdictionCode(visit.jurisdiction);
  const event = v.parse(EventSchema, {
    v: 0,
    type: "consent",
    app: app.id,
    subject: claims.sbj,
    actor: claims.sub,
    authority: claims.auth,
    occurredAt: toTimestamp(context.now),
    origin: "core",
    context: {
      locale: inForce.version.locale,
      ...(region === undefined ? {} : { region }),
      gpc: visit.gpc,
    },
    version: inForce.version.number,
    policy: inForce.version.root,
    offered,
    granted: [...declarations].toSorted(),
    // The portal presents what the party switches on, each with its box (protocol §7).
    presented: [...declarations].toSorted(),
    proof: await hashProof(proof),
  });
  if (event.type !== "consent") throw new Error("Not a consent record");
  const key = await signingKey(context.env);
  const receipt = await signConsentReceipt(event, {
    privateKey: key.privateKey,
    kid: key.kid,
    issuer: context.origin,
    now: context.now,
  });
  return recordConsent(
    context,
    app,
    { event, proof, receipt },
    {
      withKeys: async (run) => run({ keys: await publicKeys(context.env) }),
      issuer: context.origin,
      origin: "core",
    },
  );
}

/**
 * Records a withdrawal from the portal (protocol §7): one `withdrawn` record of origin `core`.
 * It takes effect at once: the state core answers changes with it, and the app and the
 * middleware are poked to fetch it. It is dated after every record the party has, so that a
 * consent the middleware dated slightly ahead does not outrank it. A declaration the policy has dropped can still be withdrawn.
 */
export async function withdrawFromPortal(
  context: ConsentContext,
  user: UserCaller,
  declarations: readonly string[],
): Promise<StoredEvent> {
  const { app, claims } = user;
  // The latest record decides. Core accepts records of the middleware that are dated a little
  // ahead of its own clock, so "now" may lie before a consent that is already stored. The
  // withdrawal is dated after everything the party has, or it would not take effect.
  const known = await context.store.subjectEvents(app.id, claims.sbj);
  const latest = Math.max(0, ...known.map((event) => timestampMs(event.occurredAt)));
  const input = {
    v: 0,
    type: "withdrawn",
    app: app.id,
    subject: claims.sbj,
    actor: claims.sub,
    authority: claims.auth,
    occurredAt: toTimestamp(Math.max(context.now, latest + 1)),
    origin: "core",
    declarations: [...declarations].toSorted(),
  } as const;
  const refusal = recordRefusal(input, await knownDeclarations(context.store, app.id));
  if (refusal !== null) throw refused(refusal, "The withdrawal must not be recorded.");
  return recordCoreEvent(context, app.id, input);
}
