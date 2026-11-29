/**
 * The sign-in stub. A real app authenticates its users; the example takes the user's word for who
 * they are and hands out a session token. Everything consent-related works from the session's
 * subject IDs, exactly as it would behind real authentication.
 */
import * as v from "valibot";
import { APP } from "./consent.ts";
import { ensureSchema } from "./data.ts";

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

const Slug = v.pipe(v.string(), v.regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "Expected a short slug"));

/** Body of `POST /sign-in`. */
export const SignInSchema = v.strictObject({
  /** The user's ID in the shop. */
  user: Slug,
  /** The company the user buys for, if any. */
  org: v.exactOptional(Slug),
  /** Whether the user administers that company's account: may accept documents for it. */
  orgAdmin: v.exactOptional(v.boolean()),
});

/** Who is signed in, as consentedge subjects (`person:shop/alice`, `org:shop/acme`). */
export interface Session {
  token: string;
  /** The signed-in person. */
  person: string;
  /** The organisation the person acts within. */
  org?: string;
  orgAdmin: boolean;
}

/** Starts a session and returns it. */
export async function signIn(
  db: D1Database,
  input: v.InferOutput<typeof SignInSchema>,
): Promise<Session> {
  await ensureSchema(db);
  const session: Session = {
    token: crypto.randomUUID().replaceAll("-", ""),
    person: `person:${APP}/${input.user}`,
    ...(input.org === undefined ? {} : { org: `org:${APP}/${input.org}` }),
    orgAdmin: input.org !== undefined && input.orgAdmin === true,
  };
  await db
    .prepare(
      "INSERT INTO sessions (token, user_id, org_id, org_admin, expires_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(
      session.token,
      session.person,
      session.org ?? null,
      session.orgAdmin ? 1 : 0,
      new Date(Date.now() + SESSION_TTL_MS).toISOString(),
    )
    .run();
  return session;
}

/** The session of a request (`Authorization: Bearer <token>`), or `undefined`. */
export async function sessionOf(db: D1Database, request: Request): Promise<Session | undefined> {
  const token = /^Bearer ([0-9a-f]{32})$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (token === undefined) return undefined;
  await ensureSchema(db);
  const row = await db
    .prepare("SELECT user_id, org_id, org_admin FROM sessions WHERE token = ? AND expires_at > ?")
    .bind(token, new Date().toISOString())
    .first<{ user_id: string; org_id: string | null; org_admin: number }>();
  if (!row) return undefined;
  return {
    token,
    person: row.user_id,
    ...(row.org_id === null ? {} : { org: row.org_id }),
    orgAdmin: row.org_admin === 1,
  };
}
