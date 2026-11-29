/**
 * Everything outside core that the end-to-end tests need, as one small HTTP server:
 *
 * - the admin sign-in (stands in for Cloudflare Access) and the CI token issuer (stands in for
 *   GitHub Actions): each publishes a key set, and mints tokens for the tests under `/__mint/`;
 * - an app: its key set, the endpoints an app implements (webhooks, export, erase, request
 *   status), and identity tokens for its users.
 *
 * Keys are made fresh on every start and never leave the process. Core itself is the real Worker
 * with real local bindings; only the network around it is played here.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  base64UrlEncode,
  generateEd25519KeyPair,
  exportPublicJwk,
  signAppToken,
  signIdentityToken,
} from "@consentedge/schema";
import type { AuthorityScope } from "@consentedge/schema";
import { ADMIN_AUDIENCE, CORE_ORIGIN, STUB_ORIGIN } from "./ports.ts";

/** A token issuer with an RS256 key, as Access and GitHub Actions have. */
interface Issuer {
  issuer: string;
  key: CryptoKey;
  jwks: { keys: Record<string, unknown>[] };
}

async function rsaIssuer(name: string): Promise<Issuer> {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return {
    issuer: `${STUB_ORIGIN}/idp/${name}`,
    key: pair.privateKey,
    jwks: {
      keys: [{ kty: "RSA", n: jwk.n, e: jwk.e, kid: `${name}-key`, alg: "RS256", use: "sig" }],
    },
  };
}

function encode(value: unknown): string {
  return base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));
}

async function rs256(
  issuer: Issuer,
  kid: string,
  claims: Record<string, unknown>,
): Promise<string> {
  const input = `${encode({ alg: "RS256", typ: "JWT", kid })}.${encode(claims)}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    issuer.key,
    new TextEncoder().encode(input),
  );
  return `${input}.${base64UrlEncode(new Uint8Array(signature))}`;
}

const inSeconds = (offset: number): number => Math.floor(Date.now() / 1000) + offset;

/** What an app of the stub knows. */
interface StubApp {
  privateKey: CryptoKey;
  kid: string;
  jwks: { keys: unknown[] };
  /** Status documents for `GET /requests/{id}`, by the app's request ID. */
  statuses: Map<string, unknown>;
  /** Paths core called, in order. */
  received: string[];
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text === "" ? {} : (JSON.parse(text) as Record<string, unknown>);
}

function send(response: ServerResponse, status: number, body?: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(body === undefined ? undefined : JSON.stringify(body));
}

/** Starts the stub on `port`. */
export async function startStub(port: number): Promise<Server> {
  const admin = await rsaIssuer("admin");
  const ci = await rsaIssuer("ci");
  const apps = new Map<string, StubApp>();

  async function appOf(id: string): Promise<StubApp> {
    let app = apps.get(id);
    if (!app) {
      const pair = await generateEd25519KeyPair();
      const jwk = await exportPublicJwk(pair.publicKey);
      app = {
        privateKey: pair.privateKey,
        kid: jwk.kid ?? `${id}-key`,
        jwks: { keys: [jwk] },
        statuses: new Map(),
        received: [],
      };
      apps.set(id, app);
    }
    return app;
  }

  async function mint(kind: string, body: Record<string, unknown>): Promise<string> {
    if (kind === "admin") {
      const email = String(body["email"]);
      return rs256(admin, "admin-key", {
        iss: admin.issuer,
        aud: [ADMIN_AUDIENCE],
        sub: `user-${email}`,
        email,
        exp: inSeconds(3600),
      });
    }
    if (kind === "ci") {
      return rs256(ci, "ci-key", {
        iss: ci.issuer,
        aud: CORE_ORIGIN,
        sub: `repo:${String(body["repository"])}:ref:${String(body["ref"])}`,
        repository: body["repository"],
        ref: body["ref"],
        exp: inSeconds(300),
      });
    }
    const id = String(body["app"]);
    const app = await appOf(id);
    const signer = { privateKey: app.privateKey, kid: app.kid };
    if (kind === "app") {
      return signAppToken({ iss: id, aud: CORE_ORIGIN, exp: inSeconds(120) }, signer);
    }
    const person = `person:${id}/${String(body["user"])}`;
    return signIdentityToken(
      {
        iss: id,
        aud: CORE_ORIGIN,
        sub: person,
        sbj: typeof body["subject"] === "string" ? body["subject"] : person,
        auth: (body["authority"] as AuthorityScope[] | undefined) ?? [
          "consent.manage",
          "terms.accept",
          "data.request",
        ],
        ...(typeof body["org"] === "string" ? { org: body["org"] } : {}),
        exp: inSeconds(240),
        jti: crypto.randomUUID(),
      },
      signer,
    );
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", STUB_ORIGIN);
    const path = url.pathname;
    if (path === "/") return send(response, 200, { name: "consentedge-e2e-stub" });
    if (path === "/idp/admin/jwks") return send(response, 200, admin.jwks);
    if (path === "/idp/ci/jwks") return send(response, 200, ci.jwks);

    const minting = /^\/__mint\/(admin|ci|app|identity)$/.exec(path);
    if (minting?.[1] && request.method === "POST") {
      return send(response, 200, { token: await mint(minting[1], await readJson(request)) });
    }

    const scoped = /^\/apps\/([a-z0-9-]+)(\/.*)$/.exec(path);
    if (!scoped?.[1] || !scoped[2]) return send(response, 404, { error: "no route" });
    const app = await appOf(scoped[1]);
    const rest = scoped[2];
    if (rest === "/.well-known/jwks.json") return send(response, 200, app.jwks);
    if (rest === "/__received") return send(response, 200, app.received);
    if (rest === "/__status" && request.method === "POST") {
      const body = await readJson(request);
      app.statuses.set(String(body["id"]), body);
      return send(response, 204);
    }
    app.received.push(`${request.method} ${rest}`);
    if (request.method === "POST" && rest === "/webhooks") return send(response, 204);
    if (request.method === "POST" && (rest === "/export" || rest === "/erase")) {
      const body = await readJson(request);
      return send(response, 200, { id: `job-${String(body["request"])}` });
    }
    const status = /^\/requests\/([^/]+)$/.exec(rest);
    if (request.method === "GET" && status?.[1]) {
      const id = decodeURIComponent(status[1]);
      return send(
        response,
        200,
        app.statuses.get(id) ?? { id, kind: "export", status: "in_progress" },
      );
    }
    return send(response, 404, { error: "no route" });
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(() => send(response, 500, { error: "stub failed" }));
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return server;
}
