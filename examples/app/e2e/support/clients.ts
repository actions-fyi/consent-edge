/**
 * The people in the tests, each talking to the system the way they really do: an administrator to
 * core's admin API, a customer to the shop, and the same customer to core's user API after
 * following the shop's link into the privacy centre.
 */
import type { Issuer } from "./issuer.ts";
import { APP_ORIGIN, CORE_ORIGIN, PRIVACY_CONTACT } from "./ports.ts";

/** A response with its parsed body. */
export interface Answer<T = Record<string, unknown>> {
  status: number;
  body: T;
}

async function answer<T>(response: Response): Promise<Answer<T>> {
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text === "" ? null : JSON.parse(text);
  } catch {
    body = { text };
  }
  return { status: response.status, body: body as T };
}

function init(options: { method?: string; body?: unknown }, headers: Record<string, string>) {
  return {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers: {
      ...headers,
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  };
}

/** Calls core's admin API as `email` (default: the privacy contact). */
export async function admin<T = Record<string, unknown>>(
  issuer: Issuer,
  path: string,
  options: { method?: string; body?: unknown; email?: string } = {},
): Promise<Answer<T>> {
  const token = await issuer.adminToken(options.email ?? PRIVACY_CONTACT);
  return answer<T>(
    await fetch(
      `${CORE_ORIGIN}/admin/api${path}`,
      init(options, { "cf-access-jwt-assertion": token }),
    ),
  );
}

/** Calls the shop, with a session token of its sign-in if given. */
export async function shop<T = Record<string, unknown>>(
  path: string,
  options: { method?: string; body?: unknown; token?: string } = {},
): Promise<Answer<T>> {
  return answer<T>(
    await fetch(
      `${APP_ORIGIN}${path}`,
      init(
        options,
        options.token === undefined ? {} : { authorization: `Bearer ${options.token}` },
      ),
    ),
  );
}

/** A prompt as the shop's sign-in lists it. */
export interface ShopPrompt {
  kind: "consent" | "announcement" | "acceptance" | "notice";
  for: string;
  cause?: string;
  purpose?: string;
  document?: string;
  revision?: number;
  policy?: string;
  section?: { text?: string };
  sections?: { text?: string }[];
}

/** Signs in to the shop. Returns the session token and the pending prompts. */
export async function signIn(
  user: string,
  company?: { org: string; orgAdmin?: boolean },
): Promise<{ token: string; prompts: ShopPrompt[] }> {
  const { status, body } = await shop<{ token: string; prompts: ShopPrompt[] }>("/sign-in", {
    body: { user, ...company },
  });
  if (status !== 200) throw new Error(`Sign-in failed: ${status} ${JSON.stringify(body)}`);
  return body;
}

/** A session of core's user API, opened the way the privacy centre opens it. */
export interface PrivacyCentre {
  /** What core says the session is for. */
  session: { subject: string; actor: string; org: string | null; authority: string[] };
  call<T = Record<string, unknown>>(
    path: string,
    options?: { method?: string; body?: unknown },
  ): Promise<Answer<T>>;
}

/**
 * Follows the shop's link into the privacy centre: asks the shop for the link, takes the identity
 * token from its fragment as the dashboard's page does, and exchanges it for a session at core.
 */
export async function openPrivacyCentre(shopToken: string): Promise<PrivacyCentre> {
  const link = await shop<{ url: string }>("/privacy-centre", { token: shopToken });
  const url = new URL(link.body.url);
  if (`${url.origin}${url.pathname}` !== `${CORE_ORIGIN}/user/`) {
    throw new Error(
      `The link does not lead to core's user dashboard: ${url.origin}${url.pathname}`,
    );
  }
  const identity = url.hash.replace(/^#token=/, "");
  const opened = await answer<PrivacyCentre["session"] & { token: string }>(
    await fetch(`${CORE_ORIGIN}/user/api/session`, {
      method: "POST",
      headers: { authorization: `Bearer ${identity}` },
    }),
  );
  if (opened.status !== 201) {
    throw new Error(`Core did not open a session: ${opened.status} ${JSON.stringify(opened.body)}`);
  }
  const { token, ...session } = opened.body;
  return {
    session,
    call: async (path, options = {}) =>
      answer(
        await fetch(
          `${CORE_ORIGIN}/user/api${path}`,
          init(options, { authorization: `Bearer ${token}` }),
        ),
      ),
  };
}
