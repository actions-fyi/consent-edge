/**
 * Seeding and inspecting core over HTTP, the way its real clients do: the admin API with a token
 * of the admin sign-in, manifest submission with a CI token, the user API with a session.
 */
import { hashSection, PROTOCOL_HEADER } from "@consentedge/schema";
import type { ManifestInput } from "@consentedge/schema";
import { CORE_ORIGIN, STUB_ORIGIN } from "./ports.ts";

/** The privacy contact the tests name, and an administrator who is not. */
export const PRIVACY_CONTACT = "privacy@example.org";
export const OTHER_ADMIN = "ops@example.org";

/** The app of the tests, the repository its manifest comes from, and one of its users. */
export const APP = "shop";
export const REPOSITORY = "acme/shop";
export const REF = "refs/heads/main";

async function json<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.url}: ${response.status} ${text}`);
  return (text === "" ? undefined : JSON.parse(text)) as T;
}

/** Asks the stub for a token: `admin`, `ci`, `app` or `identity`. */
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

/** One purpose of a test manifest with the text of its section. */
export interface Declared {
  name: string;
  instrument: ManifestInput["purposes"][number]["instrument"];
  text: string;
  optional?: boolean;
  data?: Record<string, ("collect" | "store" | "use" | "share")[]>;
  recipients?: string[];
  retention?: string;
  revision?: number;
}

/** The declarations the tests start from: what a small shop does with its customers' data. */
export const DECLARED: readonly Declared[] = [
  {
    name: "account",
    instrument: "contract",
    text: "## Your account\n\nWe keep your email address and your name to sign you in and to send you messages about your orders.",
    data: { "contact.email": ["collect", "store", "use"], "contact.name": ["collect", "store"] },
    retention: "P3Y",
  },
  {
    name: "newsletter",
    instrument: "consent",
    text: "## Newsletter\n\nOnce a month we send you news about **new products**. We use your email address for this and nothing else.",
    data: { "contact.email": ["use", "share"] },
    recipients: ["mailer.example"],
    retention: "P2Y",
  },
  {
    name: "product-analytics",
    instrument: "consent",
    text: "## Product analytics\n\nWe count which pages of the shop you use so that we can improve them.\n\n- Page views\n- Clicks on products",
    data: { "usage.page_views": ["collect", "store", "use"] },
    retention: "P90D",
  },
  {
    name: "fraud-prevention",
    instrument: "legitimate_interest",
    text: "## Protection against fraud\n\nWe check orders for signs of misuse.",
    data: { "order.history": ["use"] },
    retention: "P1Y",
  },
  {
    name: "invoices",
    instrument: "legal_obligation",
    text: "## Invoices\n\nTax law requires us to keep invoices.",
    data: { "order.invoice": ["store"] },
    retention: "P10Y",
  },
];

/** Registers the test app: its key set and endpoints are the stub's, its CI the stub's issuer. */
export async function registerApp(app: string = APP): Promise<void> {
  await admin(`/apps/${app}`, {
    method: "PUT",
    body: {
      jwksUrl: `${STUB_ORIGIN}/apps/${app}/.well-known/jwks.json`,
      baseUrl: `${STUB_ORIGIN}/apps/${app}`,
      ciTrust: [{ repository: REPOSITORY, ref: REF }],
    },
  });
}

/** Names the privacy contact and the controller, as the setup wizard would. */
export async function completeSetup(): Promise<void> {
  await admin("/setup", {
    method: "PUT",
    body: {
      privacyContact: PRIVACY_CONTACT,
      variables: {
        "controller.name": "Acme Shop GmbH",
        "controller.address": "Beispielstraße 1, 10115 Berlin",
        "controller.email": "privacy@example.org",
      },
    },
  });
}

/** Submits a manifest as the app's CI would. Returns the IDs of the pending versions. */
export async function submitManifest(
  declared: readonly Declared[],
  tier: "editorial" | "additive" | "breaking",
  options: { app?: string; commit?: string } = {},
): Promise<string[]> {
  const app = options.app ?? APP;
  const sections: { hash: string; text: string }[] = [];
  const purposes: ManifestInput["purposes"] = [];
  for (const purpose of declared) {
    const hash = await hashSection(purpose.text);
    sections.push({ hash, text: purpose.text });
    purposes.push({
      id: `${app}/${purpose.name}`,
      class: "personal",
      owner: "person",
      instrument: purpose.instrument,
      optional: purpose.optional ?? purpose.instrument === "consent",
      revision: purpose.revision ?? 1,
      data: purpose.data ?? { "contact.email": ["use"] },
      recipients: purpose.recipients ?? [],
      ...(purpose.retention === undefined ? {} : { retention: purpose.retention }),
      section: { path: `sections/${purpose.name}.md`, hash },
    });
  }
  const response = await fetch(`${CORE_ORIGIN}/v1/apps/${app}/manifests`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await mint("ci", { repository: REPOSITORY, ref: REF })}`,
      "content-type": "application/json",
      [PROTOCOL_HEADER]: "0",
    },
    body: JSON.stringify({
      manifest: {
        v: 0,
        app,
        commit: options.commit ?? "4f1c2ab",
        purposes,
        stores: [],
        lowering: [],
      },
      sections,
      tier,
    }),
  });
  const body = await json<{ policyVersions: { id: string }[] }>(response);
  return body.policyVersions.map((version) => version.id);
}

/** Approves versions as the privacy contact and publishes what is due. */
export async function approveAndPublish(ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    await admin(`/policy-versions/${encodeURIComponent(id)}/approve`, { method: "POST" });
  }
  await admin("/publish", { method: "POST" });
}

/** The app's policy versions in one state. */
export async function versionsIn(
  state: "pending" | "approved" | "published" | "rejected",
  app: string = APP,
): Promise<{ id: string; version: { document: string } }[]> {
  const { policyVersions } = await admin<{
    policyVersions: { id: string; version: { document: string } }[];
  }>(`/policy-versions?app=${app}&state=${state}`);
  return policyVersions;
}

/**
 * Brings core to where every test file can start: setup complete, the app registered, and its
 * first manifest published. Does nothing that is already done, so files can run on their own or
 * after one another.
 */
export async function baseline(): Promise<void> {
  await completeSetup();
  await registerApp();
  if ((await versionsIn("published")).length === 0) {
    await approveAndPublish(await submitManifest(DECLARED, "additive"));
  }
}

/** Switches a purpose on or off for the deployment. */
export async function enablePurpose(purpose: string, enabled = true): Promise<void> {
  await admin("/purposes", { method: "PUT", body: { purpose, enabled } });
}

/** The link an app gives its user to open the privacy centre: the identity token in the fragment. */
export async function privacyCentreLink(
  name: string,
  more: { subject?: string; org?: string; authority?: string[]; path?: string } = {},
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
