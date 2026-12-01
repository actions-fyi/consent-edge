/**
 * What the tests share: a world with the test app, the double of core, a middleware that signs
 * consent headers as the real one does, a clock, and a way to run code inside a request.
 */
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import {
  computeConsentState,
  CONSENT_HEADER,
  entitledDeclarations,
  exportPrivateJwk,
  exportPublicJwk,
  generateEd25519KeyPair,
  gpcRefused,
  grantExpiry,
  resolveJurisdiction,
  signConsentToken,
  subjectKind,
  type ConsentTokenClaims,
  type Ed25519PublicJwk,
  type Jurisdiction,
} from "@consentedge/schema";
import {
  withConsentedge,
  type BackgroundError,
  type Options,
  type SessionIdentity,
} from "../../src/index.ts";
import { INSTANCE, type Wrapped } from "../../src/handlers.ts";
import type { Instance } from "../../src/instance.ts";
import { APP_TABLES, features, stores } from "./app.ts";
import { build } from "./consentedge.build.ts";
import { CoreDouble } from "./core-double.ts";

export const APP = "example";
export const CORE_ORIGIN = "https://core.test";
export const SITE_ORIGIN = "https://www.example.test";
export const START = Date.parse("2026-11-30T10:00:00.000Z");
export const DAY = 24 * 60 * 60 * 1000;

/** A middleware for the tests: it signs consent headers as the real one does (protocol §12). */
export class GateDouble {
  jwk: Ed25519PublicJwk;
  private keys: CryptoKeyPair;
  private readonly now: () => number;
  /** How often the key set was read. */
  fetches = 0;

  private constructor(keys: CryptoKeyPair, jwk: Ed25519PublicJwk, now: () => number) {
    this.keys = keys;
    this.jwk = jwk;
    this.now = now;
  }

  static async create(now: () => number): Promise<GateDouble> {
    const keys = await generateEd25519KeyPair();
    return new GateDouble(keys, await exportPublicJwk(keys.publicKey), now);
  }

  async rotateKey(): Promise<void> {
    this.keys = await generateEd25519KeyPair();
    this.jwk = await exportPublicJwk(this.keys.publicKey);
  }

  /** Serves the key set at the middleware's well-known path. */
  readonly fetch = async (): Promise<Response> => {
    this.fetches++;
    return Response.json({ keys: [this.jwk] });
  };

  /** Signs claims as they are; `overrides` replace what the middleware would say. */
  async sign(
    claims: Pick<ConsentTokenClaims, "sub" | "st" | "jur" | "ent" | "gpc">,
    overrides: Partial<ConsentTokenClaims> & { privateKey?: CryptoKey } = {},
  ): Promise<string> {
    const { privateKey, ...claimOverrides } = overrides;
    const iat = Math.floor(this.now() / 1000);
    return signConsentToken(
      { iss: SITE_ORIGIN, aud: APP, iat, exp: iat + 60, ...claims, ...claimOverrides },
      { privateKey: privateKey ?? this.keys.privateKey, kid: this.jwk.kid },
    );
  }

  /**
   * The consent header the middleware would set for a party: its state from core's records and
   * the policy version in force, its jurisdiction and what it is entitled to on `path` (on the
   * site as a whole without one).
   */
  async header(
    core: CoreDouble,
    subject: string,
    options: { country?: string; region?: string; gpc?: boolean; path?: string } = {},
  ): Promise<string> {
    const jur: Jurisdiction = resolveJurisdiction({
      country: options.country ?? "DE",
      region: options.region ?? null,
    });
    const version = core.inForce?.version ?? null;
    const st = await computeConsentState({
      subject,
      events: core.eventsOf(subject),
      version,
      expiry: grantExpiry(core.settings ?? {}, this.now()),
    });
    const declarations = version?.declarations ?? [];
    const gpc = options.gpc ?? false;
    const kind = subjectKind(subject);
    const ent = entitledDeclarations({
      declarations,
      party: kind ? { kind, grants: st.grants, presented: st.presented } : null,
      jurisdiction: jur,
      path: options.path,
      refused: gpcRefused({ signal: gpc, jurisdiction: jur, declarations, grants: st.grants }),
    });
    const { digest: _digest, ...state } = st;
    return this.sign({ sub: subject, st: state, jur, ent, gpc });
  }
}

/** What a call into the app takes. */
export interface CallInput {
  method?: string;
  path?: string;
  /** Who is signed in, as the app's session cookie says. */
  session?: SessionIdentity | null;
  /** The value of the consent header. */
  consent?: string;
  headers?: Record<string, string>;
  body?: unknown;
  cf?: Record<string, unknown>;
}

/** One test's world. */
export interface World {
  core: CoreDouble;
  gate: GateDouble;
  clock: { now: number };
  /** What the SDK reported through `onError`. */
  errors: BackgroundError[];
  /** The outbound requests declaration code made. */
  outbound: { url: string; body: string }[];
  inst: Instance;
  handlers: Wrapped<Env>;
  env: Env;
  /** A fresh opaque user ID, so that tests do not see each other's rows. */
  user(): string;
  /** Runs `fn` inside a request to the app and waits for its background work. */
  call<R>(input: CallInput, fn: () => R | Promise<R>): Promise<{ response: Response; value: R }>;
  /** Sends a request to the wrapped handlers as it is. */
  send(request: Request): Promise<Response>;
  /** Runs `fn` in a scheduled-style scope without a party. */
  background<R>(fn: () => R | Promise<R>): Promise<R>;
}

function sessionCookie(session: SessionIdentity): string {
  return `session=${encodeURIComponent(JSON.stringify(session))}`;
}

/** The test app's own session: a cookie that holds who is signed in. */
export function readSession(request: Request): SessionIdentity | null {
  const match = /(?:^|;\s*)session=([^;]+)/.exec(request.headers.get("cookie") ?? "");
  return match?.[1] ? (JSON.parse(decodeURIComponent(match[1])) as SessionIdentity) : null;
}

let counter = 0;

/** Builds a world: fresh keys, a fresh table prefix, core with the app's policy in force. */
export async function world(
  overrides: Partial<Options> = {},
  options: { inForce?: boolean } = {},
): Promise<World> {
  const clock = { now: START };
  const now = (): number => clock.now;
  const appKeys = await generateEd25519KeyPair();
  const signingKey = await exportPrivateJwk(appKeys.privateKey);
  const appPublic = await exportPublicJwk(appKeys.publicKey);
  const core = await CoreDouble.create({
    app: APP,
    origin: CORE_ORIGIN,
    appJwks: async () => ({ keys: [appPublic] }),
    now,
  });
  if (options.inForce !== false) await core.approve(build.privacy);
  const gate = await GateDouble.create(now);
  const errors: BackgroundError[] = [];
  const outbound: World["outbound"] = [];
  const run = `${Date.now().toString(36)}${(counter++).toString(36)}`;
  for (const sql of APP_TABLES) await env.DB.prepare(sql.replace(/\s+/g, " ")).run();

  let current: (() => unknown) | undefined;
  let scheduled: (() => unknown) | undefined;
  let result: unknown;
  const sdkOptions: Options = {
    build,
    db: env.DB,
    coreUrl: CORE_ORIGIN,
    signingKey: JSON.stringify(signingKey),
    siteOrigin: SITE_ORIGIN,
    session: readSession,
    features,
    stores,
    fetch: core.fetch,
    gateFetch: gate.fetch,
    outboundFetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      outbound.push({ url: String(input), body: String(init?.body ?? "") });
      return new Response(null, { status: 202 });
    }) as typeof fetch,
    now,
    tablePrefix: `t${run}_`,
    maintainOnSchedule: false,
    onError: (failure) => errors.push(failure),
    ...overrides,
  };
  // A fresh object as `env` gives every world its own SDK instance over the same bindings.
  const worldEnv = { ...env } as Env;
  const handlers = withConsentedge<Env>(() => sdkOptions, {
    async fetch() {
      result = await current?.();
      return result instanceof Response ? result : new Response(null, { status: 204 });
    },
    async scheduled() {
      result = await scheduled?.();
    },
  });
  const inst = handlers[INSTANCE](worldEnv);

  const send = async (request: Request): Promise<Response> => {
    const ctx = createExecutionContext();
    const response = await handlers.fetch(request, worldEnv, ctx);
    await waitOnExecutionContext(ctx);
    return response;
  };

  return {
    core,
    gate,
    clock,
    errors,
    outbound,
    inst,
    handlers,
    env: worldEnv,
    user: () => `u${run}${(counter++).toString(36)}`,
    send,
    async call(input, fn) {
      const headers = new Headers(input.headers);
      if (input.session) headers.set("cookie", sessionCookie(input.session));
      if (input.consent !== undefined) headers.set(CONSENT_HEADER, input.consent);
      if (input.body !== undefined && !headers.has("content-type")) {
        headers.set("content-type", "application/json");
      }
      const request = new Request(`${SITE_ORIGIN}${input.path ?? "/"}`, {
        method: input.method ?? (input.body === undefined ? "GET" : "POST"),
        headers,
        ...(input.body === undefined
          ? {}
          : { body: typeof input.body === "string" ? input.body : JSON.stringify(input.body) }),
        ...(input.cf ? { cf: input.cf } : {}),
      });
      current = fn;
      result = undefined;
      const response = await send(request);
      return { response, value: result as Awaited<ReturnType<typeof fn>> };
    },
    async background(fn) {
      scheduled = fn;
      result = undefined;
      const ctx = createExecutionContext();
      await handlers.scheduled({} as ScheduledController, worldEnv, ctx);
      await waitOnExecutionContext(ctx);
      return result as Awaited<ReturnType<typeof fn>>;
    },
  };
}

/** `person:example/<id>`. */
export function person(id: string): string {
  return `person:${APP}/${id}`;
}

/** `org:example/<id>`. */
export function org(id: string): string {
  return `org:${APP}/${id}`;
}
