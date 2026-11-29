/**
 * Guards for route handlers: a plain function, and a Hono middleware.
 */
import type { PurposeId, SubjectId } from "@consentedge/schema";
import type { Context as HonoContext, MiddlewareHandler } from "hono";
import type { Context } from "./context.ts";
import { purposesForRoute } from "./declared.ts";
import { evaluate, loadCheckParties, type CheckOptions, type Decision } from "./entitlements.ts";
import { ConfigurationError } from "./errors.ts";
import { problemResponse } from "./responses.ts";
import { loadSnapshot } from "./state/snapshot.ts";

/** What a guard protects. */
export type GuardTarget =
  /** One purpose. */
  | { purpose: PurposeId }
  /** A feature: all of its purposes. */
  | { feature: string }
  /** Every purpose whose declared `routes` cover this path. */
  | { route: string };

/** Result of {@link check}. */
export interface GuardResult {
  entitled: boolean;
  /** The decisions the result rests on. Empty for a route no purpose declares. */
  decisions: Decision[];
  /** The first purpose that is off. */
  refused?: Decision;
}

/**
 * Checks a guard target for a subject from local state. A feature the published manifest does not
 * have is refused. A route is checked against the purposes that declare it in the published
 * manifest or in the compiled-in one, so before the first sync, when nothing is known to be
 * published, a declared route is refused. A route that no purpose declares is not refused: the
 * manifests say nothing about it.
 */
export async function check(
  ctx: Context,
  subject: SubjectId,
  target: GuardTarget,
  options: CheckOptions = {},
): Promise<GuardResult> {
  const [snapshot, parties] = await Promise.all([
    loadSnapshot(ctx),
    loadCheckParties(ctx, subject, options),
  ]);
  let purposes: PurposeId[];
  if ("purpose" in target) {
    purposes = [target.purpose];
  } else if ("feature" in target) {
    const feature = snapshot.manifest?.features?.find((f) => f.id === target.feature);
    if (!feature) {
      // Report it as an unknown purpose would be: not in the published manifest.
      const refused: Decision = {
        purpose: target.feature,
        entitled: false,
        reason: "purpose_unknown",
      };
      return { entitled: false, decisions: [refused], refused };
    }
    purposes = feature.purposes;
  } else {
    // The published manifest and the one this build was compiled with: a route the build serves
    // for a purpose that is not published (yet, or any more) is refused, not waved through.
    purposes = [
      ...new Set(
        [snapshot.manifest, ctx.generated.manifest].flatMap((manifest) =>
          purposesForRoute(manifest, target.route).map((purpose) => purpose.id),
        ),
      ),
    ];
  }
  const decisions = purposes.map((purpose) => evaluate(ctx, snapshot, parties, purpose));
  const refused = decisions.find((decision) => !decision.entitled);
  return { entitled: !refused, decisions, ...(refused ? { refused } : {}) };
}

/**
 * The plain guard: `null` when the subject is entitled, otherwise a `403` problem response to
 * return from the handler. The response names the purpose and the reason, nothing about the
 * subject.
 */
export async function guard(
  ctx: Context,
  subject: SubjectId,
  target: GuardTarget,
  options: CheckOptions = {},
): Promise<Response | null> {
  const result = await check(ctx, subject, target, options);
  if (result.entitled) return null;
  return problemResponse("forbidden", {
    purpose: result.refused?.purpose,
    reason: result.refused?.reason,
  });
}

/** Options of the Hono middleware. */
export interface MiddlewareOptions {
  /**
   * What to protect. Without it, the middleware protects by the manifest: every purpose whose
   * declared `routes` cover the request path must be entitled.
   */
  target?: { purpose: PurposeId } | { feature: string };
  /**
   * The subject of the request, from the app's own session. Returning `undefined` means nobody
   * is signed in: the request gets `401`.
   */
  subject: (c: HonoContext) => SubjectId | undefined | Promise<SubjectId | undefined>;
  /** The organisation the person acts within, if any. */
  org?: (c: HonoContext) => SubjectId | undefined | Promise<SubjectId | undefined>;
}

/**
 * Hono middleware that lets a request through only if the subject is entitled. Reads local state
 * only; core is never called.
 */
export function middleware(ctx: Context, options: MiddlewareOptions): MiddlewareHandler {
  if (typeof options.subject !== "function") {
    throw new ConfigurationError("The middleware needs a subject resolver");
  }
  return async (c, next) => {
    const subject = await options.subject(c);
    if (subject === undefined) return problemResponse("unauthorized");
    const org = await options.org?.(c);
    const refusal = await guard(ctx, subject, options.target ?? { route: c.req.path }, { org });
    if (refusal) return refusal;
    await next();
    return undefined;
  };
}
