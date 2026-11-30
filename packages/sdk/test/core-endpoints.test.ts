import { env } from "cloudflare:test";
import { expect, test } from "vitest";
import {
  generateEd25519KeyPair,
  JWKS_PATH,
  PROTOCOL_HEADER,
  toTimestamp,
  type Jwks,
} from "@consentedge/schema";
import { userConsentTo } from "../src/index.ts";
import { subjectEvents } from "../src/state/events.ts";
import { build } from "./support/consentedge.build.ts";
import { DAY, person, SITE_ORIGIN, world, type World } from "./support/harness.ts";

const BASE = `${SITE_ORIGIN}/consentedge`;

function webhook(w: World, id: string, rest: Record<string, unknown>): Record<string, unknown> {
  return { v: 0, id, sentAt: toTimestamp(w.clock.now), ...rest };
}

test("the app's key set is served for the middleware and for core", async () => {
  const w = await world();
  const root = await w.send(new Request(`${SITE_ORIGIN}${JWKS_PATH}`));
  const under = await w.send(new Request(`${BASE}${JWKS_PATH}`));
  const keys = (await root.json()) as Jwks;
  expect(keys.keys).toHaveLength(1);
  expect(keys.keys[0]).toMatchObject({ kty: "OKP", crv: "Ed25519", alg: "EdDSA", use: "sig" });
  expect(keys.keys[0]).not.toHaveProperty("d");
  expect(await under.json()).toEqual(keys);
});

test("only core's signature opens the endpoints for core", async () => {
  const w = await world();
  const url = `${BASE}/webhooks`;
  const body = webhook(w, "wh_1", { type: "sync.poke", subjects: [] });
  const stranger = await generateEd25519KeyPair();
  const refused: Record<string, Request> = {
    unsigned: await w.core.signedRequest("POST", url, body, { omitSignature: true }),
    forged: await w.core.signedRequest("POST", url, body, { privateKey: stranger.privateKey }),
    "for another app": await w.core.signedRequest("POST", url, body, { audience: "other" }),
    "from another issuer": await w.core.signedRequest("POST", url, body, {
      issuer: "https://evil.example",
    }),
    "with another body": await w.core.signedRequest("POST", url, body, {
      sentBody: JSON.stringify({ ...body, subjects: [person("x")] }),
    }),
  };
  for (const [name, request] of Object.entries(refused)) {
    const response = await w.send(request);
    expect(response.status, name).toBe(401);
    expect(response.headers.get("content-type"), name).toBe("application/problem+json");
  }
  const unversioned = await w.send(
    await w.core.signedRequest("POST", url, body, { omitProtocol: true }),
  );
  expect(unversioned.status).toBe(400);

  const accepted = await w.send(await w.core.signedRequest("POST", url, body, { jti: "once" }));
  expect(accepted.status).toBe(204);
  expect(accepted.headers.get(PROTOCOL_HEADER)).toBe("0");
  // A signature is accepted once.
  const replayed = await w.send(await w.core.signedRequest("POST", url, body, { jti: "once" }));
  expect(replayed.status).toBe(401);

  const invalid = await w.send(await w.core.signedRequest("POST", url, { v: 0, type: "nope" }));
  expect(invalid.status).toBe(400);
  // A path under the base that is not core's is the app's.
  const other = await w.send(new Request(`${BASE}/something-else`));
  expect(other.status).toBe(204);
});

test("core's key set is cached, and read again after a rotation, at most once a minute", async () => {
  const w = await world();
  const url = `${BASE}/webhooks`;
  const send = async (id: string): Promise<number> =>
    (
      await w.send(
        await w.core.signedRequest(
          "POST",
          url,
          webhook(w, id, { type: "sync.poke", subjects: [] }),
        ),
      )
    ).status;
  const fetches = (): number => w.core.calls.filter((call) => call === `GET ${JWKS_PATH}`).length;
  expect(await send("a")).toBe(204);
  expect(await send("b")).toBe(204);
  expect(fetches()).toBe(1);
  await w.core.rotateKey();
  expect(await send("c")).toBe(401);
  expect(fetches()).toBe(1);
  w.clock.now += 61_000;
  expect(await send("d")).toBe(204);
  expect(fetches()).toBe(2);
});

test("sync.poke exchanges the named subjects after the response", async () => {
  const w = await world();
  const [poked, other] = [w.user(), w.user()];
  await w.core.consent(person(poked), ["newsletter"]);
  await w.core.consent(person(other), ["newsletter"]);
  const body = webhook(w, "wh_poke", { type: "sync.poke", subjects: [person(poked)] });
  const response = await w.send(await w.core.signedRequest("POST", `${BASE}/webhooks`, body));
  expect(response.status).toBe(204);
  expect(await subjectEvents(w.inst, person(poked))).toHaveLength(1);
  expect(await subjectEvents(w.inst, person(other))).toHaveLength(0);
  expect((await w.background(() => userConsentTo(poked, "newsletter"))).entitled).toBe(true);

  // The same webhook again, as a retry of core would send it: handled once.
  w.core.calls.length = 0;
  const again = await w.send(await w.core.signedRequest("POST", `${BASE}/webhooks`, body));
  expect(again.status).toBe(204);
  expect(w.core.calls.filter((call) => call.includes("/subjects/"))).toEqual([]);
});

test("policy.in_force makes the app read the version in force", async () => {
  const w = await world();
  const id = w.user();
  const version = w.core.inForce?.version;
  if (!version) throw new Error("no version");
  const body = webhook(w, "wh_policy", {
    type: "policy.in_force",
    app: "example",
    number: version.number,
    root: version.root,
    effectiveAt: version.effectiveAt,
    tier: "additive",
  });
  expect((await w.background(() => userConsentTo(id, "account"))).reason).toBe(
    "declaration_not_offered",
  );
  const response = await w.send(await w.core.signedRequest("POST", `${BASE}/webhooks`, body));
  expect(response.status).toBe(204);
  expect((await w.background(() => userConsentTo(id, "account"))).reason).toBe("ok");

  // A webhook for another app is not this app's business.
  const foreign = await w.send(
    await w.core.signedRequest("POST", `${BASE}/webhooks`, {
      ...body,
      id: "wh_foreign",
      app: "other",
    }),
  );
  expect(foreign.status).toBe(400);

  // The next version: the newsletter is gone.
  await w.core.approve(build.privacy, (declarations) =>
    declarations.filter((entry) => entry.id !== "newsletter"),
  );
  await w.send(
    await w.core.signedRequest("POST", `${BASE}/webhooks`, {
      ...body,
      id: "wh_policy_2",
      number: 2,
    }),
  );
  expect((await w.background(() => userConsentTo(id, "newsletter"))).reason).toBe(
    "declaration_not_offered",
  );
});

test("request.created records the request and starts on it", async () => {
  const w = await world();
  const id = w.user();
  await env.DB.prepare("INSERT INTO users (id, email, created_at) VALUES (?, 'x@example.test', 1)")
    .bind(id)
    .run();
  const body = webhook(w, "wh_request", {
    type: "request.created",
    request: `req_${id}`,
    kind: "erasure",
    subject: person(id),
    deadline: toTimestamp(w.clock.now + 30 * DAY),
  });
  const response = await w.send(await w.core.signedRequest("POST", `${BASE}/webhooks`, body));
  expect(response.status).toBe(204);
  expect(await env.DB.prepare("SELECT 1 FROM users WHERE id = ?").bind(id).first()).toBeNull();
  expect(w.core.statusReports.get(`req_${id}`)).toMatchObject([
    { id: `req_${id}`, kind: "erasure", status: "completed" },
  ]);
});
