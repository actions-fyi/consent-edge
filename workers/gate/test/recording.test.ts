import {
  ed25519Thumbprint,
  exportPublicJwk,
  generateEd25519KeyPair,
  GATE_WELL_KNOWN,
  PROTOCOL_HEADER,
  SIGNATURE_HEADER,
  signRequest,
  toTimestamp,
  type EventRecord,
} from "@consentedge/schema";
import { env } from "cloudflare:workers";
import { beforeEach, expect, test } from "vitest";
import { send } from "../src/outbox.ts";
import { APP } from "./support/fixtures.ts";
import {
  api,
  call,
  choose,
  consentsOf,
  core,
  coreState,
  Jar,
  jsonPage,
  origin,
  setUp,
  signIn,
  SITE,
  until,
  view,
  visitorOf,
} from "./support/harness.ts";

const CONSENT = "/.well-known/consentedge/consent";

beforeEach(async () => {
  await setUp();
  await origin({ pages: { "/api/stats": jsonPage({}, "performance-tracking") } });
});

test("the outbox says whether the queue took a message", async () => {
  expect(await send(env, [])).toBe(true);
  expect(await send(env, [{ kind: "drift", reports: [] }])).toBe(true);
  // A message the queue refuses: it is longer than a queue message may be.
  const tooLong = {
    kind: "findings" as const,
    findings: [
      {
        kind: "cookie" as const,
        decision: "unknown" as const,
        name: "x".repeat(300_000),
        where: { path: "/", source: "set_cookie" as const },
        count: 1,
        seenAt: toTimestamp(Date.now()),
      },
    ],
  };
  expect(await send(env, [tooLong])).toBe(false);
});

test("a consent core refuses for good is not kept: the visitor starts again and is asked", async () => {
  // The documents are fetched before core starts to refuse.
  await view("/", { jar: new Jar() });
  await core({ refuse: { path: "/consents", status: 422, times: 1 } });
  const jar = new Jar();
  expect((await choose(jar, "allow_all")).status).toBe(200);
  const visitor = visitorOf(jar);
  // Until core has answered, the choice stands in the cookie.
  await until(
    async () =>
      (await coreState()).requests.some(
        (request) => request.path.endsWith("/consents") && request.status === 422,
      ),
    "core's refusal",
  );
  // No record exists anywhere: the state is dropped at the next request, the cookie goes, and
  // the visitor is asked again.
  const page = await until(async () => {
    const answer = await view("/", { jar });
    return answer.status === 302 && answer;
  }, "the visitor to be asked again");
  expect(page.headers.get("location")).toBe(`${CONSENT}?return=%2F`);
  expect(page.setCookies.some((cookie) => cookie.startsWith("__Host-consentedge=;"))).toBe(true);
  expect(jar.cookies.has("__Host-consentedge")).toBe(false);
  expect((await api("/api/stats", { jar })).status).toBe(403);
  expect((await coreState()).events.filter((event) => event.subject === visitor)).toEqual([]);

  // A new choice gets a new ID and is recorded.
  await choose(jar, "allow_all");
  expect(visitorOf(jar)).not.toBe(visitor);
  await consentsOf(visitorOf(jar));
  expect((await api("/api/stats", { jar })).status).toBe(200);
});

test("a signed-in party's consent that core refuses for good gives way to core's state", async () => {
  const jar = new Jar();
  await signIn(jar, "r1");
  await api("/api/items/1", { jar });
  await core({ refuse: { path: "/consents", status: 422, times: 1 } });
  expect((await choose(jar, "allow_all")).status).toBe(200);
  await until(
    async () =>
      (await coreState()).requests.some(
        (request) => request.path.endsWith("/consents") && request.status === 422,
      ),
    "core's refusal",
  );
  // The party cookie is minutes young and names a higher consent version than core's state.
  // It does not stand all the same: core has no record of it.
  await until(
    async () => (await api("/api/stats", { jar })).status === 403,
    "core's state to replace the unrecorded one",
  );
  expect((await view("/", { jar })).headers.get("location")).toBe(`${CONSENT}?return=%2F`);
});

async function coreSigner() {
  const pair = await generateEd25519KeyPair();
  const jwk = await exportPublicJwk(pair.publicKey);
  const kid = await ed25519Thumbprint(jwk.x);
  await core({ jwks: { keys: [{ ...jwk, kid, alg: "EdDSA", use: "sig" }] } });
  return { privateKey: pair.privateKey, kid };
}

async function poke(
  subjects: string[],
  signer: { privateKey: CryptoKey; kid: string },
  change: { audience?: string; body?: string } = {},
) {
  const body = JSON.stringify({
    v: 0,
    id: crypto.randomUUID(),
    sentAt: toTimestamp(Date.now()),
    type: "sync.poke",
    subjects,
  });
  const signature = await signRequest(
    { method: "POST", url: `${SITE}${GATE_WELL_KNOWN.poke}`, body },
    { ...signer, issuer: "https://core.test", audience: change.audience ?? APP },
  );
  return call(GATE_WELL_KNOWN.poke, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [PROTOCOL_HEADER]: "0",
      [SIGNATURE_HEADER]: signature,
    },
    body: change.body ?? body,
  });
}

test("a withdrawal core recorded itself counts from the party's next request", async () => {
  const signer = await coreSigner();
  const jar = new Jar();
  await signIn(jar, "p1");
  await api("/api/items/1", { jar });
  await choose(jar, "allow_all");
  const account = `person:${APP}/p1`;
  await consentsOf(account);
  expect((await api("/api/stats", { jar })).status).toBe(200);

  // The party withdraws in the privacy portal: core records it, the middleware does not see it.
  const withdrawal: EventRecord = {
    v: 0,
    app: APP,
    type: "withdrawn",
    subject: account,
    actor: account,
    authority: ["consent.manage"],
    origin: "core",
    occurredAt: toTimestamp(Date.now() + 1000),
    declarations: ["performance-tracking"],
  };
  await core({ events: [withdrawal] });
  // The party cookie is seconds old, so nothing would be asked of core for minutes.
  expect((await api("/api/stats", { jar })).status).toBe(200);

  expect((await poke([account, "device:someone"], signer)).status).toBe(204);
  // At once: the very next request is decided with core's state.
  expect((await api("/api/stats", { jar })).status).toBe(403);
});

test("only core pokes: a request that is not signed by core for this site changes nothing", async () => {
  const signer = await coreSigner();
  const stranger = await generateEd25519KeyPair();
  const account = `person:${APP}/p2`;
  expect((await poke([account], { privateKey: stranger.privateKey, kid: "x" })).status).toBe(401);
  expect((await poke([account], signer, { audience: "other-app" })).status).toBe(401);
  expect((await poke([account], signer, { body: '{"subjects":[]}' })).status).toBe(401);
  expect((await call(GATE_WELL_KNOWN.poke, { method: "POST", body: "{}" })).status).toBe(400);
  expect((await call(GATE_WELL_KNOWN.poke)).status).toBe(400);
  // Nothing was asked of core for the subject.
  expect(
    (await coreState()).requests.filter((request) => request.path.includes("/subjects/")),
  ).toEqual([]);
});
