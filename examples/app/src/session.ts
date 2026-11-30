/**
 * The shop's own session: a random token in the cookie `session`, and a row in `sessions`.
 *
 * `readSession` is the `session` callback of the SDK. It is the one place that reads the request
 * and the database by itself. What it reads is kept under the declaration `account`: the app
 * says so with the `identity` option, and the analyzer labels these reads with it. Handlers ask
 * `signedIn()` instead, which reads the party the SDK set for the request; a request that does
 * processes `account`.
 */
import { parseSubject } from "@consentedge/schema";
import { currentParty, type SessionIdentity } from "@consentedge/sdk";

/** The name of the session cookie. PRIVACY.md declares it under `account`. */
export const SESSION_COOKIE = "session";

/** Sessions end after 30 days. */
const SESSION_SECONDS = 30 * 24 * 60 * 60;

interface SessionRow {
  user_id: string;
  organisation: string | null;
  representative: number;
}

function identityOf(row: SessionRow): SessionIdentity {
  if (row.organisation === null) return { user: row.user_id };
  return {
    user: row.user_id,
    organisation: row.organisation,
    // Only an authorised representative consents for the organisation.
    authority: row.representative === 1 ? ["consent.manage"] : [],
  };
}

function cookieOf(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return null;
}

/** Who is signed in on this request, from the session cookie. `null` for nobody. */
export async function readSession(
  db: D1Database,
  request: Request,
): Promise<SessionIdentity | null> {
  const token = cookieOf(request, SESSION_COOKIE);
  if (token === null || token === "") return null;
  const row = await db
    .prepare("SELECT user_id, organisation, representative FROM sessions WHERE token = ?")
    .bind(token)
    .first<SessionRow>();
  return row ? identityOf(row) : null;
}

/** The organisation a customer last signed in for, for the consent query. `null` for none. */
export async function organisationOf(db: D1Database, user: string): Promise<string | null> {
  const row = await db
    .prepare(
      "SELECT organisation FROM sessions WHERE user_id = ? AND organisation IS NOT NULL ORDER BY created_at DESC LIMIT 1",
    )
    .bind(user)
    .first<{ organisation: string }>();
  return row?.organisation ?? null;
}

/** The `Set-Cookie` value that starts a session. `Secure` on every site but the local machine. */
export function sessionCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/** The `Set-Cookie` value that ends a session. */
export function sessionEndCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/** Who the SDK says is signed in on the current request. */
export interface SignedIn {
  /** The customer number: the shop's opaque ID of the person. */
  user: string;
  /** The organisation the person acts for, if any. */
  organisation: string | null;
}

/** The signed-in customer of the current request; `null` for an anonymous visitor or nobody. */
export function signedIn(): SignedIn | null {
  const party = currentParty();
  if (!party?.actor) return null;
  const person = parseSubject(party.actor);
  const subject = parseSubject(party.subject);
  if (!person) return null;
  return {
    user: person.id,
    organisation: subject?.kind === "organisation" ? subject.id : null,
  };
}
