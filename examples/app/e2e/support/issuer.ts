/**
 * The two identity providers outside the system, as one small HTTP server: the admin sign-in
 * (stands in for Cloudflare Access) and the CI token issuer (stands in for GitHub Actions). Each
 * publishes an RS256 key set, as the real ones do. The admin tokens are minted for the tests; the
 * CI tokens are requested by the CLI itself from a token endpoint like the one of a GitHub
 * Actions runner. The private keys are made fresh for every run and never leave the process.
 *
 * Nothing of consentedge is played here: core and the app are the real Workers.
 */
import { createServer, type Server } from "node:http";
import { base64UrlEncode } from "@consentedge/schema";
import { ADMIN_AUDIENCE, CORE_ORIGIN, ISSUER_ORIGIN, ISSUER_PORT } from "./ports.ts";

interface Provider {
  issuer: string;
  key: CryptoKey;
  jwks: { keys: Record<string, unknown>[] };
}

async function provider(name: string): Promise<Provider> {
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
    issuer: `${ISSUER_ORIGIN}/${name}`,
    key: pair.privateKey,
    jwks: {
      keys: [{ kty: "RSA", n: jwk.n, e: jwk.e, kid: `${name}-key`, alg: "RS256", use: "sig" }],
    },
  };
}

function encode(value: unknown): string {
  return base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));
}

async function sign(from: Provider, kid: string, claims: Record<string, unknown>): Promise<string> {
  const input = `${encode({ alg: "RS256", typ: "JWT", kid })}.${encode(claims)}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    from.key,
    new TextEncoder().encode(input),
  );
  return `${input}.${base64UrlEncode(new Uint8Array(signature))}`;
}

const inSeconds = (offset: number): number => Math.floor(Date.now() / 1000) + offset;

/** The running issuer. */
export interface Issuer {
  /** Worker variables that make core trust the two providers. */
  coreVariables: Record<string, string>;
  /** A token of the admin sign-in for `email`. */
  adminToken(email: string): Promise<string>;
  /**
   * The environment a CI job of `repository` on `ref` runs in: where it can request its OIDC
   * token, as GitHub Actions sets it for jobs with `id-token: write`. The CLI asks there for a
   * token with the audience it thinks core expects, and gets exactly that audience.
   */
  ciJob(claims: { repository: string; ref: string }): Record<string, string>;
  close(): Promise<void>;
}

/** Starts the issuer. */
export async function startIssuer(): Promise<Issuer> {
  const admin = await provider("admin");
  const ci = await provider("ci");
  // What the runner hands a job to request its token with. Made per run, like the keys.
  const runnerToken = crypto.randomUUID();

  async function answer(url: URL, authorization: string | undefined): Promise<unknown> {
    if (url.pathname === "/admin/jwks") return admin.jwks;
    if (url.pathname === "/ci/jwks") return ci.jwks;
    // The token endpoint of the CI runner: the job names the audience, the runner the rest.
    if (url.pathname === "/ci/token" && authorization === `Bearer ${runnerToken}`) {
      const repository = url.searchParams.get("repository");
      const ref = url.searchParams.get("ref");
      const value = await sign(ci, "ci-key", {
        iss: ci.issuer,
        aud: url.searchParams.get("audience"),
        sub: `repo:${repository}:ref:${ref}`,
        repository,
        ref,
        exp: inSeconds(300),
      });
      return { value };
    }
    return null;
  }

  const server: Server = createServer((request, response) => {
    void answer(new URL(request.url ?? "/", ISSUER_ORIGIN), request.headers.authorization).then(
      (body) => {
        response.writeHead(body ? 200 : 404, { "content-type": "application/json" });
        response.end(JSON.stringify(body ?? { error: "no route" }));
      },
    );
  });
  await new Promise<void>((resolve) => server.listen(ISSUER_PORT, "127.0.0.1", resolve));
  return {
    coreVariables: {
      CORE_ORIGIN,
      ADMIN_JWT_ISSUER: admin.issuer,
      ADMIN_JWT_AUDIENCE: ADMIN_AUDIENCE,
      ADMIN_JWKS_URL: `${admin.issuer}/jwks`,
      CI_OIDC_ISSUER: ci.issuer,
      CI_OIDC_JWKS_URL: `${ci.issuer}/jwks`,
    },
    adminToken: (email) =>
      sign(admin, "admin-key", {
        iss: admin.issuer,
        aud: [ADMIN_AUDIENCE],
        sub: `user-${email}`,
        email,
        exp: inSeconds(600),
      }),
    ciJob: ({ repository, ref }) => {
      const url = new URL(`${ISSUER_ORIGIN}/ci/token`);
      url.searchParams.set("repository", repository);
      url.searchParams.set("ref", ref);
      return {
        ACTIONS_ID_TOKEN_REQUEST_URL: url.href,
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: runnerToken,
      };
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
