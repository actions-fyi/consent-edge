/**
 * Seeding and inspecting core over HTTP, the way its real clients do: the admin API with a token
 * of the admin sign-in, the protocol endpoints with a gate token of the middleware, the user API
 * with a session.
 */
import { encodeTrace, hashProof, PROTOCOL_HEADER, summarizeTrace } from "@consentedge/schema";
import type { ConsentProof, EventInput, PolicyVersion, TraceSample } from "@consentedge/schema";
import { CORE_ORIGIN, STUB_ORIGIN } from "./ports.ts";

/** The privacy contact the tests name, and an administrator who is not. */
export const PRIVACY_CONTACT = "privacy@example.org";
export const OTHER_ADMIN = "ops@example.org";

/** The app of the tests: it owns its policy and serves it as a `PRIVACY.md`. */
export const APP = "shop";

/** A site without the SDK: its policy is written in the admin dashboard. */
export const SITE = "blog";

async function json<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.url}: ${response.status} ${text}`);
  return (text === "" ? undefined : JSON.parse(text)) as T;
}

/** Asks the stub for a token: `admin`, `app`, `gate` or `identity`. */
export async function mint(kind: string, body: Record<string, unknown>): Promise<string> {
  const response = await fetch(`${STUB_ORIGIN}/__mint/${kind}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  return (await json<{ token: string }>(response)).token;
}

/** The header Cloudflare Access adds to every request of a signed-in administrator. */
export async function accessHeaders(email: string): Promise<Record<string, string>> {
  return { "cf-access-jwt-assertion": await mint("admin", { email }) };
}

/** Calls the admin API as `email`. */
export async function admin<T = unknown>(
  path: string,
  options: { method?: string; body?: unknown; email?: string } = {},
): Promise<T> {
  const response = await fetch(`${CORE_ORIGIN}/admin/api${path}`, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers: {
      ...(await accessHeaders(options.email ?? PRIVACY_CONTACT)),
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  return json<T>(response);
}

/**
 * The policy the tests start from: what a small shop does with its customers' data, as the
 * `PRIVACY.md` the shop serves.
 */
export const POLICY = `<!-- consentedge:policy
app: ${APP}
locale: en
-->

# Privacy policy

{{controller.name}} runs this shop. Questions go to {{controller.email}}.

<!-- consentedge:declaration
id: account
optional: false
owner: person
data: contact.email = collect, store, use
data: contact.name = collect, store
retention: P3Y
cookies: session
-->

## Your account

We keep your email address and your name to sign you in and to send you messages about your orders.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: newsletter
optional: true
owner: person
category: functionality
data: contact.email = use, share
recipients: mailer.example
retention: P2Y
-->

## Newsletter

Once a month we send you news about **new products**. We use your email address for this and nothing else.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: product-analytics
optional: true
owner: person
category: measurement
data: usage.page_views = collect, store, use
hosts: *.analytics.example
cookies: _shop_stats*
retention: P90D
-->

## Product analytics

We count which pages of the shop you use so that we can improve them.

- Page views
- Clicks on products

<!-- /consentedge:declaration -->
`;

/**
 * A later content of the shop's policy: the newsletter's text reads differently, and product
 * analytics sets one more cookie. Adding a pattern to an optional declaration is a breaking
 * change, so its revision is raised.
 */
export const POLICY_CHANGED = POLICY.replace("Once a month", "Twice a month").replace(
  "cookies: _shop_stats*",
  "revision: 2\ncookies: _shop_stats*, _ga",
);

/** The same change without the raised revision: it breaks a revision rule. */
export const POLICY_UNREVISED = POLICY.replace(
  "cookies: _shop_stats*",
  "cookies: _shop_stats*, _ga",
);

/** The policy of the site without the SDK, as an administrator would write it. */
export const SITE_POLICY = `<!-- consentedge:policy
app: ${SITE}
locale: en
-->

# Privacy policy

{{controller.name}} runs this blog. Questions go to {{controller.email}}.

<!-- consentedge:declaration
id: operation
revision: 1
optional: false
owner: person
category: necessary
-->

## Running the site

We process what is needed to show you this site.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: comments
revision: 1
optional: true
owner: person
category: functionality
cookies: comment_author_*
-->

## Comments

We remember your name for the comment form.

<!-- /consentedge:declaration -->
`;

/** The values the test policies are approved with. */
export const VARIABLES = {
  "controller.name": "Acme Shop GmbH",
  "controller.email": "privacy@example.org",
};

/**
 * Registers the test app: its key set and endpoints are the stub's, and the stub's origin is the
 * site its middleware stands on.
 */
export async function registerApp(app: string = APP): Promise<void> {
  await admin(`/apps/${app}`, {
    method: "PUT",
    body: {
      jwksUrl: `${STUB_ORIGIN}/apps/${app}/.well-known/jwks.json`,
      baseUrl: `${STUB_ORIGIN}/apps/${app}`,
      gateOrigin: STUB_ORIGIN,
    },
  });
}

/**
 * Brings the site without the SDK to where a test can start: registered, with a policy written
 * for it and in force. Does nothing that is already done.
 */
export async function authoredSite(): Promise<void> {
  await registerApp(SITE);
  if ((await versionsIn("in_force", SITE)).length > 0) return;
  const answer = await admin<{ status: string; version: PolicyVersion }>(
    `/apps/${SITE}/policy/authored`,
    { body: { content: SITE_POLICY } },
  );
  await approve(answer.version.number, SITE);
}

/** Names the privacy contact and the template variable values, as the setup wizard would. */
export async function completeSetup(): Promise<void> {
  await admin("/setup", {
    method: "PUT",
    body: { privacyContact: PRIVACY_CONTACT, variables: VARIABLES },
  });
}

/** Calls a protocol endpoint of core as the middleware in front of the app. */
export async function gate<T = unknown>(
  path: string,
  body?: unknown,
  app: string = APP,
): Promise<T> {
  const response = await fetch(`${CORE_ORIGIN}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${await mint("gate", { app })}`,
      [PROTOCOL_HEADER]: "0",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return json<T>(response);
}

/** Calls a protocol endpoint of core as the app's server, with an app token. */
export async function asApp<T = unknown>(
  path: string,
  body?: unknown,
  app: string = APP,
): Promise<T> {
  const response = await fetch(`${CORE_ORIGIN}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${await mint("app", { app })}`,
      [PROTOCOL_HEADER]: "0",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return json<T>(response);
}

/** The middleware reports the `PRIVACY.md` it read from the app. Returns the version. */
export async function observePolicy(
  content: string = POLICY,
  app: string = APP,
): Promise<PolicyVersion> {
  const response = await gate<{ status: string; version: PolicyVersion }>(
    `/v1/apps/${app}/policy/observed`,
    { content, observedAt: new Date().toISOString() },
    app,
  );
  if (response.status === "invalid") throw new Error("The test policy is not valid");
  return response.version;
}

/** The privacy contact approves a version; it comes into force at once. */
export async function approve(number: number, app: string = APP): Promise<void> {
  await admin(`/apps/${app}/policy/versions/${number}/approve`, {
    method: "POST",
    body: { variables: VARIABLES },
  });
}

/** The newest version of an app's policy, with its text. */
export async function latestVersion(
  app: string = APP,
): Promise<{ version: PolicyVersion; content: string }> {
  const { versions } = await admin<{ versions: { version: PolicyVersion }[] }>(
    `/apps/${app}/policy/versions`,
  );
  const number = versions[0]?.version.number;
  if (number === undefined) throw new Error(`${app} has no policy version`);
  return admin(`/apps/${app}/policy/versions/${number}`);
}

/** The app's policy versions in one state, newest first. */
export async function versionsIn(
  state: PolicyVersion["state"],
  app: string = APP,
): Promise<PolicyVersion[]> {
  const { versions } = await admin<{ versions: { version: PolicyVersion }[] }>(
    `/apps/${app}/policy/versions`,
  );
  return versions.map((entry) => entry.version).filter((version) => version.state === state);
}

/**
 * Brings core to where every test file can start: setup complete, the app registered, and its
 * first policy version in force. Does nothing that is already done, so files can run on their
 * own or after one another.
 */
export async function baseline(): Promise<void> {
  await completeSetup();
  await registerApp();
  if ((await versionsIn("in_force")).length === 0) {
    await approve((await observePolicy()).number);
  }
}

/**
 * A proof of consent that verifies: the page was scrolled to the end of the policy and the
 * button pressed within its boundaries.
 */
export function proofOf(surface: ConsentProof["surface"] = "consent_page"): ConsentProof {
  const samples: TraceSample[] = [
    { kind: "s", t: 400, x: 0, y: 600 },
    { kind: "m", t: 650, x: 300, y: 880 },
    { kind: "d", t: 786, x: 312, y: 905 },
    { kind: "u", t: 871, x: 312, y: 905 },
  ];
  const summary = summarizeTrace(samples);
  return {
    v: 0,
    surface,
    trace: encodeTrace(samples),
    dropped: 0,
    summary,
    viewport: { width: 1280, height: 720 },
    policyEnd: 1200,
    endReached: true,
    button: {
      id: surface === "consent_page" ? "allow_selected" : "confirm",
      text: surface === "consent_page" ? "Allow selected" : "Confirm",
      rect: { x: 280, y: 890, width: 160, height: 40 },
    },
    activation: "pointer",
    landing: { x: 312, y: 905 },
    pressedAt: summary.durationMs,
    ...(surface === "portal" ? {} : { page: "0123456789abcdef0123456789abcdef" }),
  };
}

/**
 * Records a consent as the middleware would after a visitor pressed "Allow selected": the
 * record for the version in force, its proof, and the middleware's receipt. Returns the record's
 * ID.
 */
export async function recordConsent(
  subject: string,
  granted: string[],
  app: string = APP,
): Promise<string> {
  const [version] = await versionsIn("in_force", app);
  if (!version) throw new Error("No policy version is in force");
  const offered: Record<string, { revision: number; block: string }> = {};
  for (const declaration of version.declarations) {
    if (declaration.optional) {
      offered[declaration.id] = { revision: declaration.revision, block: declaration.block };
    }
  }
  const proof = proofOf();
  const person = subject.startsWith("device:") ? undefined : subject;
  const event: EventInput = {
    v: 0,
    type: "consent",
    app,
    subject,
    ...(person === undefined ? {} : { actor: person, authority: ["consent.manage"] }),
    occurredAt: new Date(Date.now() - 1000).toISOString(),
    origin: "gate",
    version: version.number,
    policy: version.root,
    offered,
    presented: Object.keys(offered).toSorted(),
    granted: granted.toSorted(),
    proof: await hashProof(proof),
  };
  const { receipt } = await json<{ receipt: string }>(
    await fetch(`${STUB_ORIGIN}/__receipt`, { method: "POST", body: JSON.stringify(event) }),
  );
  const { id } = await gate<{ id: string }>(
    `/v1/apps/${app}/consents`,
    { event, proof, receipt },
    app,
  );
  return id;
}

/** The link an app gives its user to open the privacy centre: the identity token in the fragment. */
export async function privacyCentreLink(
  name: string,
  more: { subject?: string; authority?: string[]; path?: string } = {},
): Promise<string> {
  const { path, ...identity } = more;
  const token = await mint("identity", { app: APP, user: name, ...identity });
  return `/user${path ?? "/"}#token=${token}`;
}

/** Calls the user API for `user` with a session of its own, to prepare or check state. */
export async function user<T = unknown>(
  name: string,
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const identity = await mint("identity", { app: APP, user: name });
  const session = await json<{ token: string }>(
    await fetch(`${CORE_ORIGIN}/user/api/session`, {
      method: "POST",
      headers: { authorization: `Bearer ${identity}` },
    }),
  );
  const response = await fetch(`${CORE_ORIGIN}/user/api${path}`, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers: {
      authorization: `Bearer ${session.token}`,
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  return json<T>(response);
}

/** Makes the stub app report a request as completed, with a download link for an export. */
export async function completeAtApp(requestId: string, kind: "export" | "erasure"): Promise<void> {
  await fetch(`${STUB_ORIGIN}/apps/${APP}/__status`, {
    method: "POST",
    body: JSON.stringify({
      id: `job-${requestId}`,
      kind,
      status: "completed",
      completedAt: new Date().toISOString(),
      ...(kind === "export"
        ? {
            download: {
              url: `${STUB_ORIGIN}/apps/${APP}/downloads/${requestId}.zip`,
              expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
            },
          }
        : {}),
    }),
  });
}
