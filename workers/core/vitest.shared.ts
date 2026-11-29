import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { ed25519Thumbprint, SIGNATURE_HEADER, verifySignedRequest } from "@consentedge/schema";

// Keys for the tests, made fresh for every run so that none is ever committed: core's signing key,
// the keys of the apps the tests register, and the keys of the two identity providers the tests
// stand up (CI and the admin sign-in).
async function ed25519Jwk(): Promise<JsonWebKey> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  return (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
}

async function rsaJwk(): Promise<JsonWebKey> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  return (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
}

/** The origin the tests call core on, and the value of `CORE_ORIGIN` in tests. */
const CORE_ORIGIN = "https://core.example";

/**
 * The test apps. Test files that look at what an app received use an app of their own, because
 * the app servers below are shared by all files of a run.
 */
const APPS = [
  "app-a",
  "app-b",
  "app-flow",
  "app-policy",
  "app-hooks",
  "app-requests",
  "app-user",
  "app-admin",
];

const coreKey = await ed25519Jwk();
const signingKey = JSON.stringify(coreKey);
/** What core publishes at its key set URL; the test apps verify against it. */
const corePublicKeys = {
  keys: [
    {
      kty: "OKP",
      crv: "Ed25519",
      x: coreKey.x ?? "",
      kid: await ed25519Thumbprint(coreKey.x ?? ""),
      alg: "EdDSA",
      use: "sig",
    },
  ],
};
const appKeys: Record<string, JsonWebKey> = Object.fromEntries(
  await Promise.all(APPS.map(async (app) => [app, await ed25519Jwk()] as const)),
);
/** RS256 keys, as GitHub Actions and Cloudflare Access use. */
const oidcKeys = { ci: await rsaJwk(), admin: await rsaJwk() };

/** The key ID under which a test app's key is published. */
function kid(app: string): string {
  return `${app}-key`;
}

function appJwks(app: string): Response {
  const jwk = appKeys[app];
  if (!jwk) return new Response("not found", { status: 404 });
  return Response.json({
    keys: [{ kty: jwk.kty, crv: jwk.crv, x: jwk.x, kid: kid(app), alg: "EdDSA", use: "sig" }],
  });
}

function oidcJwks(name: keyof typeof oidcKeys): Response {
  const jwk = oidcKeys[name];
  return Response.json({
    keys: [{ kty: "RSA", n: jwk.n, e: jwk.e, kid: `${name}-key`, alg: "RS256", use: "sig" }],
  });
}

/** One request a test app received from core. */
interface Received {
  method: string;
  path: string;
  body: unknown;
  /** `ok`, or why the signature did not verify. */
  signature: string;
}

/** What a test app remembers and how it was told to behave. */
interface AppState {
  received: Received[];
  /** Answer this many webhook deliveries with 503 before accepting. */
  failWebhooks: number;
  /** Status documents for `GET /requests/{id}`, by the app's request ID. */
  statuses: Record<string, unknown>;
}

const apps = new Map<string, AppState>();

function stateOf(app: string): AppState {
  let state = apps.get(app);
  if (!state) {
    state = { received: [], failWebhooks: 0, statuses: {} };
    apps.set(app, state);
  }
  return state;
}

/**
 * A small app server: the endpoints an app implements (protocol section 10), verifying core's
 * signature on every call the way an app would, against core's public key. Two extra paths let a
 * test see what arrived and set the app's behaviour: `GET /__received` and `POST /__control`.
 */
async function appServer(app: string, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const state = stateOf(app);
  if (url.pathname === "/.well-known/jwks.json") return appJwks(app);
  if (url.pathname === "/__received") return Response.json(state.received);
  if (url.pathname === "/__control") {
    const control = (await request.json()) as Partial<AppState> & { reset?: boolean };
    if (control.reset) apps.delete(app);
    const next = stateOf(app);
    if (control.failWebhooks !== undefined) next.failWebhooks = control.failWebhooks;
    if (control.statuses) Object.assign(next.statuses, control.statuses);
    return new Response(null, { status: 204 });
  }

  const body = request.method === "GET" ? undefined : await request.text();
  let signature = "ok";
  try {
    await verifySignedRequest(
      {
        method: request.method,
        url: request.url,
        body,
        signature: request.headers.get(SIGNATURE_HEADER),
      },
      corePublicKeys,
      { issuer: CORE_ORIGIN, audience: app },
    );
  } catch (error) {
    signature = error instanceof Error ? error.message : "failed";
  }
  state.received.push({
    method: request.method,
    path: url.pathname,
    body: body === undefined || body === "" ? null : JSON.parse(body),
    signature,
  });
  if (signature !== "ok") return new Response("bad signature", { status: 401 });

  if (request.method === "POST" && url.pathname === "/webhooks") {
    if (state.failWebhooks > 0) {
      state.failWebhooks -= 1;
      return new Response("busy", { status: 503 });
    }
    return new Response(null, { status: 204 });
  }
  if (request.method === "POST" && (url.pathname === "/export" || url.pathname === "/erase")) {
    const { request: id } = JSON.parse(body ?? "{}") as { request: string };
    return Response.json({ id: `job-${id}` });
  }
  const status = /^\/requests\/([^/]+)$/.exec(url.pathname);
  if (request.method === "GET" && status?.[1]) {
    const id = decodeURIComponent(status[1]);
    return Response.json(state.statuses[id] ?? { id, kind: "export", status: "in_progress" });
  }
  return new Response("no route", { status: 404 });
}

/**
 * The Workers test plugin for core. Tests run inside workerd against real local bindings: no
 * fakes for bindings.
 *
 * - `SIGNING_KEY` is the secret core needs; Wrangler reads secrets from the process environment.
 * - `TEST_APP_KEYS` and `TEST_OIDC_KEYS` hand private keys to the tests, which sign tokens with
 *   them as an app, as CI and as the admin sign-in would.
 * - The only thing answered here is the network: `https://<app>.test` is a test app (its key set
 *   and its endpoints), `https://ci.test` and `https://access.test` publish the key sets of the
 *   two identity providers. Every other outbound request fails.
 */
export function coreTestPlugin(
  bindings: Record<string, string> = {},
): ReturnType<typeof cloudflareTest> {
  process.env["SIGNING_KEY"] = signingKey;
  return cloudflareTest({
    wrangler: { configPath: "./wrangler.jsonc" },
    miniflare: {
      // Deliver queued messages at once instead of after the five seconds a batch may wait.
      queueConsumers: {
        "consentedge-webhooks": {
          maxBatchSize: 10,
          maxBatchTimeout: 0,
          maxRetries: 8,
          deadLetterQueue: "consentedge-webhooks-dlq",
        },
      },
      bindings: {
        TEST_APP_KEYS: JSON.stringify(appKeys),
        TEST_OIDC_KEYS: JSON.stringify(oidcKeys),
        CORE_ORIGIN,
        CI_OIDC_ISSUER: "https://ci.test",
        CI_OIDC_JWKS_URL: "https://ci.test/.well-known/jwks",
        ADMIN_JWT_ISSUER: "https://access.test",
        ADMIN_JWT_AUDIENCE: "test-admin-audience",
        ADMIN_JWKS_URL: "https://access.test/cdn-cgi/access/certs",
        ...bindings,
      },
      async outboundService(request: Request) {
        const url = new URL(request.url);
        if (url.hostname === "ci.test" && url.pathname === "/.well-known/jwks") {
          return oidcJwks("ci");
        }
        if (url.hostname === "access.test" && url.pathname === "/cdn-cgi/access/certs") {
          return oidcJwks("admin");
        }
        const app = /^([a-z0-9-]+)\.test$/.exec(url.hostname)?.[1];
        if (app && APPS.includes(app)) return appServer(app, request);
        return new Response("no route", { status: 502 });
      },
    },
  });
}
