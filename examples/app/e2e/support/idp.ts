/**
 * The admin sign-in of the end-to-end environment: a small HTTP server that stands in for
 * Cloudflare Access. It publishes a key set and mints a token for an email address. Everything
 * else in the environment is the real thing.
 *
 * The key is made fresh on every start and never leaves the process.
 */
import { createServer, type Server } from "node:http";
import { ADMIN_AUDIENCE, IDP_ORIGIN } from "./ports.ts";

const KID = "admin-key";
const TOKEN_SECONDS = 3600;

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** Starts the sign-in on `port`. `POST /token?email=…` answers `{ token }`. */
export async function startIdp(port: number): Promise<Server> {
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
  const jwks = { keys: [{ kty: "RSA", n: jwk.n, e: jwk.e, kid: KID, alg: "RS256", use: "sig" }] };

  async function token(email: string): Promise<string> {
    const claims = {
      iss: IDP_ORIGIN,
      aud: [ADMIN_AUDIENCE],
      sub: `user-${email}`,
      email,
      exp: Math.floor(Date.now() / 1000) + TOKEN_SECONDS,
    };
    const input = `${encode({ alg: "RS256", typ: "JWT", kid: KID })}.${encode(claims)}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      pair.privateKey,
      new TextEncoder().encode(input),
    );
    return `${input}.${Buffer.from(signature).toString("base64url")}`;
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", IDP_ORIGIN);
    const send = (status: number, body: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (url.pathname === "/jwks") return send(200, jwks);
    const email = url.searchParams.get("email");
    if (url.pathname === "/token" && request.method === "POST" && email) {
      token(email).then(
        (signed) => send(200, { token: signed }),
        () => send(500, { error: "signing failed" }),
      );
      return;
    }
    send(404, { error: "no route" });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return server;
}
