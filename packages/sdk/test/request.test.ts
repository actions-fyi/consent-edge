import { expect, test } from "vitest";
import {
  APP_WELL_KNOWN,
  CONSENT_HEADER,
  generateEd25519KeyPair,
  IDENTITY_HEADER,
  JWKS_PATH,
  parsePrivacyMd,
  PRIVACY_MD_CONTENT_TYPE,
  PROCESSED_HEADER,
  RouteMapSchema,
  snapshotDeclarations,
  verifyIdentityAssertion,
  type Jwks,
} from "@consentedge/schema";
import * as v from "valibot";
import {
  consentTo,
  currentParty,
  identify,
  portalUrl,
  readBody,
  readCookie,
  readHeader,
  readParam,
  readQuery,
  Refused,
  respond,
  respondRefused,
  ScopeError,
} from "../src/index.ts";
import { reveal, seal } from "../src/labelled.ts";
import { compose } from "./support/app.ts";
import { build } from "./support/consentedge.build.ts";
import {
  APP,
  CORE_ORIGIN,
  org,
  person,
  SITE_ORIGIN,
  world,
  type World,
} from "./support/harness.ts";

async function appKeys(w: World): Promise<Jwks> {
  const response = await w.send(new Request(`${SITE_ORIGIN}${JWKS_PATH}`));
  expect(response.status).toBe(200);
  return (await response.json()) as Jwks;
}

test("the build module is what the CLI would emit from the PRIVACY.md beside it", async () => {
  const parsed = parsePrivacyMd(build.privacy);
  if (!parsed.ok) throw new Error("PRIVACY.md does not parse");
  // Stale? Run `pnpm --filter @consentedge/sdk fixture`.
  expect(build.declarations).toEqual(await snapshotDeclarations(parsed.policy));
  expect(build.app).toBe(parsed.policy.app);
  expect(v.is(RouteMapSchema, build.routes)).toBe(true);
});

test("the three well-known paths: the policy, the route map, the identity", async () => {
  const w = await world();
  const privacy = await w.send(new Request(`${SITE_ORIGIN}${APP_WELL_KNOWN.privacy}`));
  expect(privacy.headers.get("content-type")).toBe(PRIVACY_MD_CONTENT_TYPE);
  expect(await privacy.text()).toBe(build.privacy);

  const routes = await w.send(new Request(`${SITE_ORIGIN}${APP_WELL_KNOWN.routeMap}`));
  expect(routes.headers.get("content-type")).toBe("application/json");
  expect(await routes.json()).toEqual(build.routes);

  const nobody = await w.send(new Request(`${SITE_ORIGIN}${APP_WELL_KNOWN.identity}`));
  expect(await nobody.json()).toEqual({ assertion: null });
  expect(nobody.headers.get("cache-control")).toBe("no-store");

  const id = w.user();
  const somebody = await w.send(
    new Request(`${SITE_ORIGIN}${APP_WELL_KNOWN.identity}`, {
      headers: { cookie: `session=${encodeURIComponent(JSON.stringify({ user: id }))}` },
    }),
  );
  const { assertion } = (await somebody.json()) as { assertion: string };
  const claims = await verifyIdentityAssertion(assertion, await appKeys(w), {
    issuer: APP,
    now: w.clock.now,
  });
  expect(claims).toMatchObject({
    iss: APP,
    sub: person(id),
    sbj: person(id),
    auth: ["consent.manage", "data.request"],
  });
  expect(claims.exp - (claims.iat ?? 0)).toBe(300);

  const post = await w.send(
    new Request(`${SITE_ORIGIN}${APP_WELL_KNOWN.privacy}`, { method: "POST" }),
  );
  expect(post.status).toBe(405);
  // None of them reached the app's handler or needed a party.
  expect(privacy.headers.has(PROCESSED_HEADER)).toBe(false);
});

test("the party is the one the middleware's consent header names", async () => {
  const w = await world();
  const device = "device:AAAAAAAAAAAAAAAAAAAAAA";
  await w.core.consent(device, ["newsletter"]);
  const { response, value } = await w.call(
    { consent: await w.gate.header(w.core, device) },
    async () => ({ party: currentParty(), newsletter: await consentTo("newsletter") }),
  );
  expect(value.party).toEqual({ subject: device, authority: [] });
  expect(value.newsletter).toEqual({ declaration: "newsletter", entitled: true, reason: "ok" });
  // An anonymous visitor is no news to the middleware.
  expect(response.headers.has(IDENTITY_HEADER)).toBe(false);
  expect(w.gate.fetches).toBe(1);
  expect(w.errors).toEqual([]);
});

test("a consent header that does not verify counts for nothing", async () => {
  const w = await world();
  const id = w.user();
  await w.core.consent(person(id), ["newsletter"]);
  const state = {
    sub: person(id),
    st: {
      subject: person(id),
      policyVersion: 1,
      consentVersion: 1,
      answered: null,
      presented: ["newsletter"],
      grants: { newsletter: { state: "granted" as const, revision: 1 } },
    },
    jur: { country: "DE", region: null, rule: null, gpc: [] },
    ent: ["account", "catalogue", "newsletter"],
    gpc: false,
  };
  const stranger = await generateEd25519KeyPair();
  const iat = Math.floor(w.clock.now / 1000);
  const bad: Record<string, string> = {
    forged: await w.gate.sign(state, { privateKey: stranger.privateKey }),
    "another app": await w.gate.sign(state, { aud: "other" }),
    "another site": await w.gate.sign(state, { iss: "https://evil.example" }),
    expired: await w.gate.sign(state, { iat: iat - 600, exp: iat - 300 }),
    "too long-lived": await w.gate.sign(state, { exp: iat + 3600 }),
    garbage: "not-a-token",
  };
  for (const [name, consent] of Object.entries(bad)) {
    w.errors.length = 0;
    const { value } = await w.call({ session: { user: id }, consent }, () =>
      consentTo("newsletter"),
    );
    // Without the middleware's word the app's own records decide; it has none yet.
    expect(value.entitled, name).toBe(false);
    expect(
      w.errors.map((failure) => failure.area),
      name,
    ).toEqual(["consent_header"]);
  }
  const good = await w.call({ session: { user: id }, consent: await w.gate.sign(state) }, () =>
    consentTo("newsletter"),
  );
  expect(good.value.entitled).toBe(true);
});

test("the middleware's keys are cached, and read again after a rotation, at most once a minute", async () => {
  const w = await world();
  const device = "device:BBBBBBBBBBBBBBBBBBBBBB";
  await w.core.consent(device, ["newsletter"]);
  const entitled = async (): Promise<boolean> => {
    const { value } = await w.call({ consent: await w.gate.header(w.core, device) }, () =>
      consentTo("newsletter"),
    );
    return value.entitled;
  };
  // The app holds no records of the visitor: only the middleware's word entitles.
  expect(await entitled()).toBe(true);
  expect(await entitled()).toBe(true);
  expect(w.gate.fetches).toBe(1);

  await w.gate.rotateKey();
  expect(await entitled()).toBe(false);
  expect(w.gate.fetches).toBe(1);
  w.clock.now += 61_000;
  expect(await entitled()).toBe(true);
  expect(w.gate.fetches).toBe(2);

  // With the keys given as an option nothing is fetched.
  const fixed = await world();
  const configured = await world({ gateKeys: { keys: [fixed.gate.jwk] } });
  await configured.core.consent(device, ["newsletter"]);
  const { value } = await configured.call(
    { consent: await fixed.gate.header(configured.core, device) },
    () => consentTo("newsletter"),
  );
  expect(value.entitled).toBe(true);
  expect(configured.gate.fetches).toBe(0);
});

test("the response carries the identity assertion when the app's session is news to the middleware", async () => {
  const w = await world();
  const id = w.user();
  const keys = await appKeys(w);
  const assertionOf = async (response: Response) =>
    verifyIdentityAssertion(response.headers.get(IDENTITY_HEADER) ?? "", keys, {
      issuer: APP,
      now: w.clock.now,
    });

  // Signed in, and the middleware named nobody.
  const first = await w.call({ session: { user: id } }, () => currentParty());
  expect(first.value).toEqual({
    subject: person(id),
    actor: person(id),
    authority: ["consent.manage", "data.request"],
  });
  expect(await assertionOf(first.response)).toMatchObject({ sub: person(id), sbj: person(id) });

  // Signed in, and the middleware named the anonymous visitor: the merge can begin.
  const device = "device:CCCCCCCCCCCCCCCCCCCCCC";
  const second = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, device) },
    () => currentParty(),
  );
  expect(second.value?.subject).toBe(person(id));
  expect(await assertionOf(second.response)).toMatchObject({ sbj: person(id) });

  // The middleware knows already: nothing to say.
  const third = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    () => currentParty(),
  );
  expect(third.response.headers.has(IDENTITY_HEADER)).toBe(false);

  // Signed out, while the middleware still names the person.
  const fourth = await w.call({ consent: await w.gate.header(w.core, person(id)) }, () =>
    currentParty(),
  );
  expect(fourth.value).toBeNull();
  expect(fourth.response.headers.get(IDENTITY_HEADER)).toBe("none");

  // Nobody, and the middleware names nobody.
  const fifth = await w.call({}, () => currentParty());
  expect(fifth.value).toBeNull();
  expect(fifth.response.headers.has(IDENTITY_HEADER)).toBe(false);
});

test("a member acts for the organisation: the party is the organisation, and members cannot consent", async () => {
  const w = await world();
  const id = w.user();
  const keys = await appKeys(w);
  const member = await w.call({ session: { user: id, organisation: "acme" } }, () =>
    currentParty(),
  );
  expect(member.value).toEqual({ subject: org("acme"), actor: person(id), authority: [] });
  const claims = await verifyIdentityAssertion(
    member.response.headers.get(IDENTITY_HEADER) ?? "",
    keys,
    { issuer: APP, now: w.clock.now },
  );
  expect(claims).toMatchObject({ sub: person(id), sbj: org("acme"), auth: [] });

  const representative = await w.call(
    { session: { user: id, organisation: "acme", authority: ["consent.manage"] } },
    () => currentParty(),
  );
  expect(representative.value?.authority).toEqual(["consent.manage"]);

  await expect(
    w.call({ session: { user: "someone@example.test" } }, () => currentParty()),
  ).rejects.toMatchObject({ name: "ConfigurationError" });
});

test("identify changes the party for the rest of the request and tells the middleware", async () => {
  const w = await world();
  const id = w.user();
  const keys = await appKeys(w);
  const signIn = await w.call({}, () => {
    const before = currentParty();
    identify({ user: id });
    return { before, after: currentParty() };
  });
  expect(signIn.value.before).toBeNull();
  expect(signIn.value.after?.subject).toBe(person(id));
  const claims = await verifyIdentityAssertion(
    signIn.response.headers.get(IDENTITY_HEADER) ?? "",
    keys,
    { issuer: APP, now: w.clock.now },
  );
  expect(claims.sbj).toBe(person(id));

  const signOut = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    () => {
      identify(null);
      return currentParty();
    },
  );
  expect(signOut.value).toBeNull();
  expect(signOut.response.headers.get(IDENTITY_HEADER)).toBe("none");
});

test("the middleware's state is not used for another party than the one it names", async () => {
  const w = await world();
  const id = w.user();
  const device = "device:DDDDDDDDDDDDDDDDDDDDDD";
  await w.core.consent(device, ["newsletter"]);
  // The visitor consented; the person who just signed in did not.
  const { value } = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, device) },
    () => consentTo("newsletter"),
  );
  expect(value.entitled).toBe(false);
});

test("inputs are labelled where they enter", async () => {
  const w = await world();
  const { value } = await w.call(
    {
      method: "POST",
      path: "/signup/42?ref=friend",
      headers: {
        "accept-language": "de",
        cookie: "session=%7B%22user%22%3A%22u1%22%7D; theme=dark",
      },
      body: { email: "a@example.test", newsletter: true, extra: "dropped" },
    },
    async () => ({
      account: await readBody("account", v.object({ email: v.string() })),
      newsletter: await readBody("newsletter", v.object({ newsletter: v.boolean() })),
      ref: readQuery("performance-tracking", "ref"),
      missing: readQuery("performance-tracking", "none"),
      language: readHeader("account", "Accept-Language"),
      theme: readCookie("account", "theme"),
      param: readParam("account", "id", "42"),
    }),
  );
  expect(value.account.labels).toEqual(["account"]);
  expect(reveal(value.account)).toEqual({ email: "a@example.test" });
  expect(value.newsletter.labels).toEqual(["newsletter"]);
  expect(reveal(value.newsletter)).toEqual({ newsletter: true });
  expect(reveal(value.ref)).toBe("friend");
  expect(reveal(value.missing)).toBeNull();
  expect(value.ref.labels).toEqual(["performance-tracking"]);
  expect(reveal(value.language)).toBe("de");
  expect(reveal(value.theme)).toBe("dark");
  expect(reveal(value.param)).toBe("42");

  const form = await w.call(
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "email=b%40example.test",
    },
    () => readBody("account", v.object({ email: v.string() })),
  );
  expect(reveal(form.value)).toEqual({ email: "b@example.test" });
});

test("an input that does not fit is a 400 problem that does not repeat the value", async () => {
  const w = await world();
  const { response } = await w.call({ body: { email: 12345678 } }, () =>
    readBody("account", v.object({ email: v.string() })),
  );
  expect(response.status).toBe(400);
  expect(response.headers.get("content-type")).toBe("application/problem+json");
  const text = await response.text();
  expect(JSON.parse(text)).toMatchObject({
    type: "urn:consentedge:problem:invalid_request",
    issues: [{ path: "email" }],
  });
  expect(text).not.toContain("12345678");

  const broken = await w.call(
    { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" },
    () => readBody("account", v.object({})),
  );
  expect(broken.response.status).toBe(400);
});

test("a response carries labelled data only for a party entitled to every label", async () => {
  const w = await world();
  const id = w.user();
  const row = seal({ email: "a@example.test", digest_day: "mon" }, ["account", "newsletter"]);
  const consent = await w.gate.header(w.core, person(id));
  const refused = await w.call({ session: { user: id }, consent }, () => respond(row));
  expect(refused.response.status).toBe(403);
  expect(await refused.response.json()).toMatchObject({
    type: "urn:consentedge:problem:consent_required",
    declarations: ["newsletter"],
    reason: "consent_missing",
    consent: "/.well-known/consentedge/consent",
  });
  expect(refused.response.headers.get(PROCESSED_HEADER)).toBe("");

  await w.core.consent(person(id), ["newsletter"]);
  const allowed = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    () => respond(row, { status: 201, headers: { "x-app": "1" } }),
  );
  expect(allowed.response.status).toBe(201);
  expect(allowed.response.headers.get("x-app")).toBe("1");
  expect(await allowed.response.json()).toEqual({ email: "a@example.test", digest_day: "mon" });
  expect(allowed.response.headers.get(PROCESSED_HEADER)).toBe("account, newsletter");

  const text = await w.call({ session: { user: id }, consent }, () =>
    respond(seal("hello", ["account"])),
  );
  expect(text.response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect(await text.response.text()).toBe("hello");

  const plain = await w.call({}, () => respond({ ok: true }));
  expect(await plain.response.json()).toEqual({ ok: true });
});

test("a refusal becomes the problem the middleware would answer with", async () => {
  const missing = respondRefused(new Refused("newsletter", "consent_withdrawn"));
  expect(missing.status).toBe(403);
  expect(await missing.json()).toMatchObject({
    declarations: ["newsletter"],
    reason: "consent_withdrawn",
  });
  const notOffered = respondRefused(new Refused("newsletter", "declaration_not_offered"));
  expect(notOffered.status).toBe(503);
  expect(await notOffered.json()).toMatchObject({
    type: "urn:consentedge:problem:declaration_not_offered",
    declarations: ["newsletter"],
  });
  const elsewhere = respondRefused(new Refused("performance-tracking", "not_in_jurisdiction"));
  expect(elsewhere.status).toBe(404);
});

test("without a consent header the place comes from Cloudflare's location data", async () => {
  const w = await world({ assumeBuildInForce: true });
  const id = w.user();
  const reason = async (cf: Record<string, unknown>): Promise<string> =>
    (await w.call({ session: { user: id }, cf }, () => consentTo("performance-tracking"))).value
      .reason;
  // In the jurisdiction the answer is about consent; outside it is about the place.
  expect(await reason({ country: "DE" })).toBe("consent_missing");
  expect(await reason({ country: "US", regionCode: "CA" })).toBe("consent_missing");
  expect(await reason({ country: "BR" })).toBe("not_in_jurisdiction");
  // An unknown place is treated as the European Union.
  expect(await reason({})).toBe("consent_missing");
});

test("the processed header lists what ran, once each, sorted", async () => {
  const w = await world();
  const id = w.user();
  await w.core.consent(person(id), ["newsletter", "performance-tracking"]);
  const user = seal({ email: "a@example.test", locale: "en" }, ["account"]);
  const { response } = await w.call(
    { session: { user: id }, consent: await w.gate.header(w.core, person(id)) },
    async () => {
      await compose(user, { title: "May" });
      await compose(user, { title: "June" });
    },
  );
  expect(response.headers.get(PROCESSED_HEADER)).toBe("account, newsletter");
  // The middleware's header is the app's to read, not to forward.
  expect(response.headers.has(CONSENT_HEADER)).toBe(false);
});

test("the privacy portal opens with a fresh identity token in the fragment", async () => {
  const w = await world();
  const id = w.user();
  const { value } = await w.call({ session: { user: id } }, () => portalUrl());
  expect(value.startsWith(`${CORE_ORIGIN}/user/#token=`)).toBe(true);
  await expect(w.call({}, () => portalUrl())).rejects.toThrow("Nobody is signed in");
});

test("the SDK's functions need the wrapped handlers around them", () => {
  expect(() => currentParty()).toThrow(ScopeError);
  expect(() => readQuery("account", "x")).toThrow(ScopeError);
});
