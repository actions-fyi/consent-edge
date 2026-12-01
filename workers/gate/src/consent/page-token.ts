/**
 * The page token (protocol §12, "The consent page"): the middleware's own evidence that it
 * served the page a choice comes from. A consent is taken only with the token of a page served to
 * a navigation, for the policy version and offer the page showed, once, and not for a press that
 * would lie before the page was served.
 */
import {
  pagePressedTooEarly,
  signPageToken,
  verifyPageToken,
  type DeclarationId,
  type PageTokenClaims,
} from "@consentedge/schema";
import { cacheKey } from "../cache.ts";
import type { Session } from "../session.ts";

/**
 * True when the request is a navigation that shows a document: `Sec-Fetch-Mode: navigate` and
 * `Sec-Fetch-Dest: document`. A script that fetches the page, and a frame, are not. A browser
 * that sends neither header is taken at its word.
 */
export function isDocumentNavigation(request: Request): boolean {
  const mode = request.headers.get("sec-fetch-mode");
  const dest = request.headers.get("sec-fetch-dest");
  if (mode === null && dest === null) return true;
  return mode === "navigate" && dest === "document";
}

/** What a page showed. */
export interface PageShown {
  surface: PageTokenClaims["srf"];
  version: number;
  root: string;
  offered: readonly DeclarationId[];
  /** Everything the page presented, required declarations included. Absent: the offer. */
  presented?: readonly DeclarationId[];
}

/**
 * The token for a page the middleware is about to serve; the empty string for a request that is
 * not a navigation. A page without a token cannot post a choice.
 */
export async function issuePageToken(session: Session, shown: PageShown): Promise<string> {
  const { runtime } = session;
  if (session.request.method !== "GET" || !isDocumentNavigation(session.request)) return "";
  return signPageToken(
    {
      issuer: runtime.config.siteOrigin,
      subject: session.identity.party?.subject,
      now: runtime.now,
      ...shown,
    },
    runtime.keys.signer,
  );
}

/** Why a page token is not taken. */
export type PageTokenRefusal =
  /** It does not verify, has run out, or is for another page, party, version or offer. */
  | "stale"
  /** It was used before. */
  | "used"
  /** The press is dated before the page was served. */
  | "too_early";

/**
 * Takes the page token of a submission: verifies it, holds it against what the submission says
 * the page showed and against the session's party, checks the time of the press, and marks it
 * used. Returns the token's ID, which goes into the proof, or why the token is refused.
 */
export async function takePageToken(
  session: Session,
  token: string,
  shown: PageShown,
  pressedAt: number,
): Promise<{ ok: true; id: string } | { ok: false; reason: PageTokenRefusal }> {
  const { runtime } = session;
  let claims: PageTokenClaims;
  try {
    claims = await verifyPageToken(token, runtime.keys.jwks, {
      issuer: runtime.config.siteOrigin,
      now: runtime.now,
    });
  } catch {
    return { ok: false, reason: "stale" };
  }
  if (
    claims.srf !== shown.surface ||
    claims.ver !== shown.version ||
    claims.root !== shown.root ||
    claims.off.join("\n") !== shown.offered.toSorted().join("\n") ||
    claims.pre.join("\n") !== (shown.presented ?? shown.offered).toSorted().join("\n") ||
    claims.sub !== session.identity.party?.subject
  ) {
    return { ok: false, reason: "stale" };
  }
  if (pagePressedTooEarly(claims, pressedAt, runtime.now))
    return { ok: false, reason: "too_early" };
  // Once: the ID is remembered for as long as the token could be shown again.
  const key = cacheKey(runtime, `page:${claims.jti}`);
  if ((await runtime.env.CACHE.get(key)) !== null) return { ok: false, reason: "used" };
  await runtime.env.CACHE.put(key, "1", {
    expirationTtl: Math.max(60, claims.exp - Math.floor(runtime.now / 1000) + 60),
  });
  return { ok: true, id: claims.jti };
}
