/**
 * A test origin: the app behind the middleware, as a real Worker. It serves the three documents
 * an app serves for the middleware (protocol §12), signs identity assertions for its session
 * cookie, and answers pages a test configures through `/__control`. `/__seen` lists the requests
 * it received, so a test can look at what the middleware forwarded.
 */
import {
  APP_WELL_KNOWN,
  ed25519Thumbprint,
  IDENTITY_HEADER,
  IDENTITY_NONE,
  importPrivateJwk,
  JWKS_PATH,
  PRIVACY_MD_CONTENT_TYPE,
  signIdentityAssertion,
  type AuthorityScope,
} from "@consentedge/schema";

interface OriginEnv {
  /** The app's slug. */
  APP: string;
  /** The app's Ed25519 private key, as a JWK. */
  APP_KEY: string;
}

interface Page {
  status?: number;
  headers?: [string, string][];
  body?: string;
}

interface Seen {
  method: string;
  path: string;
  /** The request headers, lower-cased names. */
  headers: Record<string, string>;
}

interface State {
  privacy: string | null;
  routes: unknown;
  pages: Record<string, Page>;
  seen: Seen[];
  /** How long an assertion lasts, in seconds. */
  assertionSeconds: number;
  /** The site the assertions are made for. */
  audience: string;
}

function fresh(): State {
  return {
    privacy: null,
    routes: null,
    pages: {},
    seen: [],
    assertionSeconds: 240,
    audience: "https://site.test",
  };
}

let state = fresh();

/**
 * The session cookie names the party: `session=u1` is the person `u1`;
 * `session=org.acme.u1.rep` is `u1` acting for the organisation `acme` as an authorised
 * representative, and with `member` in place of `rep` as a member who is not.
 */
async function assertionFor(env: OriginEnv, session: string): Promise<string | null> {
  if (!/^[A-Za-z0-9._-]+$/.test(session)) return null;
  const jwk = JSON.parse(env.APP_KEY) as { kty: string; crv: string; x: string; d: string };
  const org = /^org\.([a-z0-9]+)\.([a-z0-9]+)\.(rep|member)$/.exec(session);
  const person = `person:${env.APP}/${org ? org[2] : session}`;
  const auth: AuthorityScope[] = org
    ? org[3] === "rep"
      ? ["consent.manage"]
      : []
    : ["consent.manage", "data.request"];
  const now = Math.floor(Date.now() / 1000);
  return signIdentityAssertion(
    {
      iss: env.APP,
      aud: state.audience,
      sub: person,
      sbj: org ? `org:${env.APP}/${org[1]}` : person,
      auth,
      iat: now,
      exp: now + state.assertionSeconds,
    },
    { privateKey: await importPrivateJwk(jwk), kid: await ed25519Thumbprint(jwk.x) },
  );
}

function sessionOf(request: Request): string | undefined {
  return /(?:^|;\s*)session=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
}

export default {
  async fetch(request: Request, env: OriginEnv): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/__control") {
      const body = (await request.json()) as Partial<State> & { reset?: boolean };
      if (body.reset) state = fresh();
      if (body.privacy !== undefined) state.privacy = body.privacy;
      if (body.routes !== undefined) state.routes = body.routes;
      if (body.pages) Object.assign(state.pages, body.pages);
      if (body.assertionSeconds !== undefined) state.assertionSeconds = body.assertionSeconds;
      if (body.audience !== undefined) state.audience = body.audience;
      return new Response(null, { status: 204 });
    }
    if (path === "/__seen") return Response.json(state.seen);

    state.seen.push({
      method: request.method,
      path: `${path}${url.search}`,
      headers: Object.fromEntries(request.headers),
    });

    if (path === JWKS_PATH) {
      const jwk = JSON.parse(env.APP_KEY) as { x: string };
      return Response.json({
        keys: [
          {
            kty: "OKP",
            crv: "Ed25519",
            x: jwk.x,
            kid: await ed25519Thumbprint(jwk.x),
            alg: "EdDSA",
            use: "sig",
          },
        ],
      });
    }
    if (path === APP_WELL_KNOWN.privacy) {
      return state.privacy === null
        ? new Response("not found", { status: 404 })
        : new Response(state.privacy, { headers: { "content-type": PRIVACY_MD_CONTENT_TYPE } });
    }
    if (path === APP_WELL_KNOWN.routeMap) {
      return state.routes === null
        ? new Response("not found", { status: 404 })
        : Response.json(state.routes);
    }
    if (path === APP_WELL_KNOWN.identity) {
      const session = sessionOf(request);
      return Response.json({ assertion: session ? await assertionFor(env, session) : null });
    }
    if (path === "/login") {
      const session = url.searchParams.get("as") ?? "u1";
      const assertion = await assertionFor(env, session);
      return new Response("signed in", {
        headers: [
          ["content-type", "text/plain"],
          ["set-cookie", `session=${session}; Path=/; HttpOnly`],
          [IDENTITY_HEADER, assertion ?? IDENTITY_NONE],
        ],
      });
    }
    if (path === "/logout") {
      return new Response("signed out", {
        headers: [
          ["content-type", "text/plain"],
          ["set-cookie", "session=; Path=/; Max-Age=0"],
          [IDENTITY_HEADER, IDENTITY_NONE],
        ],
      });
    }
    if (path === "/socket" && request.headers.get("upgrade") === "websocket") {
      const pair = new WebSocketPair();
      pair[1].accept();
      pair[1].send("hello");
      return new Response(null, {
        status: 101,
        webSocket: pair[0],
        headers: [
          ["set-cookie", "tracker=zzz; Path=/"],
          ["set-cookie", "session=s1; Path=/"],
          [IDENTITY_HEADER, IDENTITY_NONE],
          ["Consentedge-Processed", "account"],
        ],
      });
    }
    const page = state.pages[path];
    if (!page) return new Response("no such page", { status: 404 });
    return new Response(page.body ?? "", {
      status: page.status ?? 200,
      headers: page.headers ?? [["content-type", "text/html; charset=utf-8"]],
    });
  },
};
