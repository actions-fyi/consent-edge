/**
 * What the views of the user dashboard share: the session, the API and the router.
 *
 * The dashboard is opened by the app with an identity token in the URL fragment
 * (`/user/#token=…`). The fragment is read once and removed from the address bar; the token is
 * exchanged for a short session of core, which is kept in memory only. Nothing is written to
 * cookies or storage, so closing or reloading the page ends the session.
 */
import { ApiError } from "../shared/api/client.ts";
import { takeFragmentToken } from "../shared/lib/fragment.ts";
import { createRouter } from "../shared/lib/router.svelte.ts";
import { connect, openSession, type Session, type UserApi, type Variant } from "./api.ts";
import { locale } from "../shared/i18n/locale.svelte.ts";

/** Where the user dashboard is served. */
export const BASE = "/user";

/** The name of the fragment parameter that carries the identity token. */
export const TOKEN_PARAM = "token";

/** Where the session stands. */
export type SessionState =
  | { status: "opening" }
  /** No token came with the link. */
  | { status: "none" }
  /** Core did not accept the token. */
  | { status: "refused"; error: unknown }
  | { status: "open"; info: Omit<Session, "token">; api: UserApi }
  /** The session ran out; the app has to open the dashboard again. */
  | { status: "expired" };

const state = $state<{ session: SessionState }>({ session: { status: "opening" } });

/** The router of the user dashboard. */
export const router = createRouter(BASE);

/** The session. */
export function session(): SessionState {
  return state.session;
}

/** The locale and region texts are asked for: the dashboard's language, and `?region=`. */
export function variant(): Variant {
  const region = new URLSearchParams(window.location.search).get("region");
  return { locale: locale(), ...(region === null || region === "" ? {} : { region }) };
}

/** Marks the session as over when core says so; passes every error on. */
export function sessionEnded(error: unknown): boolean {
  if (error instanceof ApiError && error.status === 401) {
    state.session = { status: "expired" };
    return true;
  }
  return false;
}

/** Wraps the API so that a session core no longer accepts shows as expired. */
function watching(api: UserApi): UserApi {
  const wrapped: Record<string, unknown> = {};
  for (const [name, call] of Object.entries(api) as [string, (...args: unknown[]) => unknown][]) {
    wrapped[name] = async (...args: unknown[]) => {
      try {
        return await call(...args);
      } catch (error) {
        sessionEnded(error);
        throw error;
      }
    };
  }
  return wrapped as unknown as UserApi;
}

/** Reads the token from the fragment and opens the session. Called once when the page loads. */
export async function start(): Promise<void> {
  const token = takeFragmentToken(TOKEN_PARAM, window);
  if (token === null) {
    state.session = { status: "none" };
    return;
  }
  try {
    const { token: sessionToken, ...info } = await openSession(token);
    state.session = { status: "open", info, api: watching(connect(sessionToken)) };
    const remaining = Date.parse(info.expiresAt) - Date.now();
    if (Number.isFinite(remaining)) {
      setTimeout(
        () => {
          state.session = { status: "expired" };
        },
        Math.max(0, remaining),
      );
    }
  } catch (error) {
    state.session = { status: "refused", error };
  }
}
