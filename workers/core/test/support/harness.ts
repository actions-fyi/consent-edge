/**
 * What the tests share: calling the Worker, registering apps and signing their tokens.
 */
import {
  base64UrlEncode,
  importPrivateJwk,
  PROTOCOL_HEADER,
  signAppToken,
  signGateToken,
  signIdentityToken,
  TOKEN_TYPES,
  signJwt,
} from "@consentedge/schema";
import type { AppTokenClaims, AuthorityScope, TokenSigner } from "@consentedge/schema";
import { env, exports } from "cloudflare:workers";
import { forgetJwks } from "../../src/auth/jwks-cache.ts";
import {
  ensureSchema,
  forgetSchema,
  openStore,
  type AppInput,
  type Store,
} from "../../src/store/index.ts";

/** The origin the tests call core on; with `CORE_ORIGIN` empty it is also the token audience. */
export const ORIGIN = "https://core.example";

/** The test apps whose keys the test configuration publishes. */
export type TestApp =
  | "app-a"
  | "app-b"
  | "app-flow"
  | "app-admin"
  | "app-policy"
  | "app-hooks"
  | "app-requests"
  | "app-user"
  | "app-gate"
  | "app-merge"
  | "app-portal"
  | "app-tasks"
  | "app-waiting";

const privateKeys = JSON.parse(env.TEST_APP_KEYS) as Record<string, JsonWebKey>;

/** The key ID under which a test app's key is published. */
export function kid(app: string): string {
  return `${app}-key`;
}

/** A test app's private key. */
export async function appKey(app: string): Promise<CryptoKey> {
  const jwk = privateKeys[app];
  if (!jwk?.x || !jwk.d) throw new Error(`No test key for ${app}`);
  return importPrivateJwk({ kty: "OKP", crv: "Ed25519", x: jwk.x, d: jwk.d });
}

/** Seconds since the epoch, `offset` seconds from now. */
export function inSeconds(offset: number): number {
  return Math.floor(Date.now() / 1000) + offset;
}

/** An app token as the app's server would sign it. `claims` and `signedBy` bend it for failures. */
export async function appToken(
  app: string,
  claims: Partial<AppTokenClaims> = {},
  options: { signedBy?: string; typ?: string } = {},
): Promise<string> {
  const signer = options.signedBy ?? app;
  const all = { iss: app, aud: ORIGIN, exp: inSeconds(120), ...claims };
  const privateKey = await appKey(signer);
  if (options.typ !== undefined) {
    return signJwt(all, privateKey, { kid: kid(signer), typ: options.typ });
  }
  return signAppToken(all, { privateKey, kid: kid(signer) });
}

/** The store on the test database, with the schema applied. */
export async function testStore(): Promise<Store> {
  await ensureSchema(env);
  return openStore(env);
}

const gatePrivateKeys = JSON.parse(env.TEST_GATE_KEYS) as Record<string, JsonWebKey>;

/** The origin of a test app's site: where its middleware stands and publishes its keys. */
export function siteOrigin(app: string): string {
  return `https://${app}.test`;
}

/** The signing key of the middleware in front of a test app. */
export async function gateSigner(app: string): Promise<TokenSigner> {
  const jwk = gatePrivateKeys[app];
  if (!jwk?.x || !jwk.d) throw new Error(`No test gate key for ${app}`);
  return {
    privateKey: await importPrivateJwk({ kty: "OKP", crv: "Ed25519", x: jwk.x, d: jwk.d }),
    kid: `${kid(app)}-gate`,
  };
}

/** A gate token as the middleware in front of `app` would sign it. */
export async function gateToken(
  app: string,
  claims: Partial<AppTokenClaims> = {},
  options: { signedBy?: string } = {},
): Promise<string> {
  return signGateToken(
    { iss: app, aud: ORIGIN, exp: inSeconds(120), ...claims },
    await gateSigner(options.signedBy ?? app),
  );
}

/** Registers a test app whose key set, endpoints and site are served at `https://<app>.test`. */
export async function registerApp(
  app: string,
  jwksUrl?: string,
  more: Partial<Omit<AppInput, "id" | "jwksUrl">> = {},
): Promise<void> {
  const store = await testStore();
  await store.putApp(
    {
      id: app,
      jwksUrl: jwksUrl ?? `https://${app}.test/.well-known/jwks.json`,
      gateOrigin: siteOrigin(app),
      ...more,
    },
    new Date().toISOString(),
  );
}

const oidcKeys = JSON.parse(env.TEST_OIDC_KEYS) as Record<"admin", JsonWebKey>;

/** A JWT signed with RS256 by the test identity provider, as Cloudflare Access would. */
export async function oidcToken(
  provider: "admin",
  claims: Record<string, unknown>,
  options: { kid?: string } = {},
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "jwk",
    oidcKeys[provider],
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const encode = (value: unknown): string =>
    base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));
  const input = `${encode({ alg: "RS256", typ: "JWT", kid: options.kid ?? `${provider}-key` })}.${encode(claims)}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(input),
  );
  return `${input}.${base64UrlEncode(new Uint8Array(signature))}`;
}

/** The privacy contact the tests name, and another administrator. */
export const PRIVACY_CONTACT = "privacy@example.org";
export const OTHER_ADMIN = "ops@example.org";

/** An admin token as Cloudflare Access would issue it for `email`. */
export function adminToken(
  email: string = PRIVACY_CONTACT,
  claims: Record<string, unknown> = {},
): Promise<string> {
  return oidcToken("admin", {
    iss: "https://access.test",
    aud: ["test-admin-audience"],
    sub: `user-${email}`,
    email,
    exp: inSeconds(300),
    ...claims,
  });
}

/** Calls the admin API as `email`, with the token in the header Access uses. */
export async function callAdmin<T = Record<string, unknown>>(
  path: string,
  options: CallOptions & { email?: string } = {},
): Promise<{ status: number; body: T; response: Response }> {
  const response = await call(`/admin/api${path}`, {
    ...options,
    protocol: null,
    headers: {
      ...options.headers,
      "cf-access-jwt-assertion": options.token ?? (await adminToken(options.email)),
    },
    token: undefined,
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as T, response };
}

/** What an identity token of the tests asserts. */
export interface Identity {
  app: TestApp;
  /** The acting person's ID within the app. */
  user: string;
  /** The party; defaults to the acting person. */
  subject?: string;
  authority?: AuthorityScope[];
}

/** An identity token as the app would mint it for a user (protocol §10). */
export async function identityToken(
  identity: Identity,
  claims: Record<string, unknown> = {},
): Promise<string> {
  const person = `person:${identity.app}/${identity.user}`;
  const all: Record<string, unknown> = {
    iss: identity.app,
    aud: ORIGIN,
    sub: person,
    sbj: identity.subject ?? person,
    auth: identity.authority ?? ["consent.manage", "data.request"],
    exp: inSeconds(120),
    jti: crypto.randomUUID(),
    ...claims,
  };
  // A claim overridden with `undefined` is left out of the token.
  for (const [name, value] of Object.entries(all)) if (value === undefined) delete all[name];
  return signIdentityToken(all as Parameters<typeof signIdentityToken>[0], {
    privateKey: await appKey(identity.app),
    kid: kid(identity.app),
  });
}

/** Opens a user session for an identity and returns the session token. */
export async function userSession(identity: Identity): Promise<string> {
  const response = await call("/user/api/session", {
    method: "POST",
    token: await identityToken(identity),
    protocol: null,
  });
  if (response.status !== 201) throw new Error(`No session: ${response.status}`);
  return ((await response.json()) as { token: string }).token;
}

/** Calls the user API with a session token. */
export async function callUser<T = Record<string, unknown>>(
  path: string,
  session: string,
  options: CallOptions = {},
): Promise<{ status: number; body: T; response: Response }> {
  const response = await call(`/user/api${path}`, { ...options, token: session, protocol: null });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as T, response };
}

/** One request a test app received from core (see `vitest.shared.ts`). */
export interface Received {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
  signature: string;
}

/** What a test app received so far. */
export async function received(app: TestApp): Promise<Received[]> {
  return (await fetch(`https://${app}.test/__received`)).json();
}

/** Resets a test app and sets how it behaves. */
export async function controlApp(
  app: TestApp,
  control: {
    reset?: boolean;
    failWebhooks?: number;
    failNotifications?: number;
    statuses?: Record<string, unknown>;
  },
): Promise<void> {
  await fetch(`https://${app}.test/__control`, { method: "POST", body: JSON.stringify(control) });
}

/**
 * Waits until a test app has received a request that fits, and returns it. Deliveries travel
 * through the real local queue and its consumer, so they arrive a moment after they were enqueued.
 */
export async function waitForReceived(
  app: TestApp,
  fits: (request: Received) => boolean,
  timeoutMs = 8000,
): Promise<Received> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = (await received(app)).find(fits);
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`The app ${app} did not receive the request`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Options of {@link call}. */
export interface CallOptions {
  method?: string;
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as is, instead of `body`. */
  rawBody?: string;
  /** Authenticate as this app's server, as the middleware in front of it, or with this token. */
  as?: TestApp;
  gate?: TestApp;
  token?: string | undefined;
  /** What Cloudflare knows about where the request comes from. */
  cf?: { country?: string; regionCode?: string };
  /** The protocol header's value; `null` leaves the header out. Default `"0"`. */
  protocol?: string | null;
  headers?: Record<string, string>;
}

/** Calls the Worker's default export as a client would. */
export async function call(path: string, options: CallOptions = {}): Promise<Response> {
  const headers = new Headers(options.headers);
  const protocol = options.protocol === undefined ? "0" : options.protocol;
  if (protocol !== null) headers.set(PROTOCOL_HEADER, protocol);
  const token =
    options.token ??
    (options.as
      ? await appToken(options.as)
      : options.gate
        ? await gateToken(options.gate)
        : undefined);
  if (token !== undefined && !headers.has("cf-access-jwt-assertion")) {
    headers.set("authorization", `Bearer ${token}`);
  }
  const body =
    options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
  if (body !== undefined) headers.set("content-type", "application/json");
  return exports.default.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: options.method ?? (body === undefined ? "GET" : "POST"),
      headers,
      ...(body === undefined ? {} : { body }),
      ...(options.cf === undefined ? {} : { cf: options.cf }),
    }),
  );
}

/** Calls and parses the JSON body. */
export async function callJson<T = Record<string, unknown>>(
  path: string,
  options: CallOptions = {},
): Promise<{ status: number; body: T; response: Response }> {
  const response = await call(path, options);
  return { status: response.status, body: (await response.json()) as T, response };
}

/**
 * Drops every table and makes the isolate forget what it knew, so the next request meets a
 * database that was never migrated.
 */
export async function wipeDatabase(): Promise<void> {
  const tables = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
  ).all<{ name: string }>();
  for (const { name } of tables.results) await env.DB.exec(`DROP TABLE "${name}"`);
  forgetSchema();
  forgetJwks();
}

/** Empties the tables of records but keeps the schema. */
export async function clearRecords(): Promise<void> {
  await ensureSchema(env);
  const tables = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE '\\_\\_%' ESCAPE '\\'",
  ).all<{ name: string }>();
  await env.DB.batch(tables.results.map(({ name }) => env.DB.prepare(`DELETE FROM "${name}"`)));
  forgetJwks();
}

export { TOKEN_TYPES };
