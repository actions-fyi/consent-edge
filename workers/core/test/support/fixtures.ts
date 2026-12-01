/**
 * Builders for what the tests send: a `PRIVACY.md`, consent records with their proof of consent
 * and receipt as a middleware would make them, and small helpers.
 */
import {
  encodeTrace,
  eventId,
  EventSchema,
  hashProof,
  signConsentReceipt,
  summarizeTrace,
} from "@consentedge/schema";
import type {
  ConsentEvent,
  ConsentProof,
  EventInput,
  Hash,
  PolicyVersion,
  TraceSample,
} from "@consentedge/schema";
import * as v from "valibot";
import { call, callAdmin, callJson, gateSigner, siteOrigin, type TestApp } from "./harness.ts";

/** A response body the test reads loosely: any JSON. */
// oxlint-disable-next-line typescript/no-explicit-any
export type Json = Record<string, any>;

/** A well-formed hash made of one hex digit repeated. */
export function h(digit: string): Hash {
  return `sha256:${digit.repeat(64)}` as Hash;
}

/** A protocol timestamp `offsetMs` from now. */
export function at(offsetMs = 0): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

/** What a test policy varies. */
export interface PolicyOptions {
  /** Free text before the declarations. Uses the variable `contact.name` unless given. */
  intro?: string;
  /** Text of the `newsletter` block. */
  newsletter?: string;
  /** Revision of `newsletter`. */
  newsletterRevision?: number;
  /** Extra attribute lines of `newsletter`, e.g. `recipients: mailer`. */
  newsletterLines?: string[];
  /** Extra attribute lines of `account`, e.g. `zones: /portal/*`. */
  accountLines?: string[];
  /** Extra attribute lines of `analytics`, e.g. a `deletion:` line. */
  analyticsLines?: string[];
  /** Leave the `analytics` declaration out. */
  withoutAnalytics?: boolean;
  /** Add an optional declaration owned by an organisation. */
  withOrganisation?: boolean;
}

/**
 * A `PRIVACY.md` of `app`: a required `account`, an optional `newsletter` (functionality), an
 * optional `analytics` (measurement, which Global Privacy Control refuses in California) and,
 * on demand, an optional `team-reports` owned by an organisation.
 */
export function privacyMd(app: string, options: PolicyOptions = {}): string {
  const lines = [
    "<!-- consentedge:policy",
    `app: ${app}`,
    "locale: en",
    "-->",
    "",
    "# Privacy policy",
    "",
    options.intro ?? "Questions go to {{contact.name}}.",
    "",
    "<!-- consentedge:declaration",
    "id: account",
    "optional: false",
    "owner: person",
    "data: account.email = collect, store, use",
    "retention: P2Y",
    "cookies: session",
    ...(options.accountLines ?? []),
    "-->",
    "",
    "## Your account",
    "",
    "We keep your email address to sign you in.",
    "",
    "<!-- /consentedge:declaration -->",
    "",
    "<!-- consentedge:declaration",
    "id: newsletter",
    `revision: ${options.newsletterRevision ?? 1}`,
    "optional: true",
    "owner: person",
    "category: functionality",
    "data: contact.email = use",
    ...(options.newsletterLines ?? []),
    "-->",
    "",
    "## Newsletter",
    "",
    options.newsletter ?? "We send you our newsletter.",
    "",
    "<!-- /consentedge:declaration -->",
  ];
  if (!options.withoutAnalytics) {
    lines.push(
      "",
      "<!-- consentedge:declaration",
      "id: analytics",
      "optional: true",
      "owner: person",
      "category: measurement",
      "data: usage.page_views = collect, use",
      "hosts: *.analytics.example",
      "scripts: cdn.analytics.example/tag/*.js",
      "cookies: _perf_*",
      ...(options.analyticsLines ?? []),
      "-->",
      "",
      "## Measurement",
      "",
      "We measure which pages are used.",
      "",
      "<!-- /consentedge:declaration -->",
    );
  }
  if (options.withOrganisation) {
    lines.push(
      "",
      "<!-- consentedge:declaration",
      "id: team-reports",
      "optional: true",
      "owner: organisation",
      "category: functionality",
      "data: team.usage = use",
      "-->",
      "",
      "## Team reports",
      "",
      "We show your organisation how its members use the product.",
      "",
      "<!-- /consentedge:declaration -->",
    );
  }
  return `${lines.join("\n")}\n`;
}

/** The variable values the test policies are approved with. */
export const VARIABLES = { "contact.name": "Example Ltd" };

/** The middleware reports a `PRIVACY.md` it read from the app. Returns the response body. */
export async function observe(app: TestApp, content: string) {
  return callJson<{
    status: "known" | "created" | "invalid";
    version: PolicyVersion;
    issues: { code: string; line: number; message: string }[];
  }>(`/v1/apps/${app}/policy/observed`, { gate: app, body: { content, observedAt: at() } });
}

/** Names the privacy contact of the deployment (the tests' `PRIVACY_CONTACT`). */
export async function setUp(more: Record<string, unknown> = {}): Promise<void> {
  const response = await callAdmin("/setup", {
    method: "PUT",
    body: { privacyContact: "privacy@example.org", ...more },
  });
  if (response.status !== 200) throw new Error(`Setup failed: ${response.status}`);
}

/** The privacy contact approves a version. Returns the response. */
export async function approve(
  app: string,
  number: number,
  body: Record<string, unknown> = { variables: VARIABLES },
  email?: string,
) {
  return callAdmin<{ version: PolicyVersion } & Record<string, unknown>>(
    `/apps/${app}/policy/versions/${number}/approve`,
    { method: "POST", body, ...(email === undefined ? {} : { email }) },
  );
}

/**
 * Brings a policy into force for a test app: the middleware reports it and the privacy contact
 * approves it. Returns the version in force.
 */
export async function inForce(app: TestApp, content = privacyMd(app)): Promise<PolicyVersion> {
  const observed = await observe(app, content);
  if (observed.body.status !== "created") {
    throw new Error(`The policy was not created: ${JSON.stringify(observed.body)}`);
  }
  const approved = await approve(app, observed.body.version.number);
  if (approved.status !== 200 || approved.body.version.state !== "in_force") {
    throw new Error(`The policy did not come into force: ${JSON.stringify(approved.body)}`);
  }
  return approved.body.version;
}

/** What a test proof varies. */
export interface ProofOptions {
  surface?: ConsentProof["surface"];
  button?: ConsentProof["button"]["id"];
  /** `keyboard`: one key press and nothing else, as a screen reader user would produce. */
  activation?: "pointer" | "keyboard";
}

/**
 * A proof of consent that verifies: the page was scrolled to the end of the policy, the pointer
 * moved to the button and pressed it within its boundaries.
 */
export function proofOf(options: ProofOptions = {}): ConsentProof {
  const button = options.button ?? "allow_selected";
  const rect = { x: 280, y: 890, width: 160, height: 40 };
  const keyboard = options.activation === "keyboard";
  const samples: TraceSample[] = keyboard
    ? [{ kind: "k", t: 900, key: "e" }]
    : [
        { kind: "s", t: 400, x: 0, y: 600 },
        { kind: "m", t: 650, x: 300, y: 880 },
        { kind: "m", t: 666, x: 310, y: 900 },
        { kind: "d", t: 786, x: 312, y: 905 },
        { kind: "u", t: 871, x: 312, y: 905 },
      ];
  const summary = summarizeTrace(samples);
  return {
    v: 0,
    surface: options.surface ?? "consent_page",
    trace: encodeTrace(samples),
    dropped: 0,
    summary,
    viewport: { width: 1280, height: 720 },
    policyEnd: 1200,
    endReached: !keyboard,
    button: {
      id: button,
      text: button === "confirm" ? "Confirm" : "Allow selected",
      rect,
    },
    activation: keyboard ? "keyboard" : "pointer",
    landing: keyboard ? null : { x: 312, y: 905 },
    pressedAt: summary.durationMs,
    // A page of the middleware names its page token; a page of the portal has none.
    ...((options.surface ?? "consent_page") === "portal"
      ? {}
      : { page: "0123456789abcdef0123456789abcdef" }),
  };
}

/** What a test consent varies. */
export interface ConsentOptions {
  subject?: string;
  /** The declarations offered; default `newsletter` and `analytics`. */
  offered?: string[];
  granted?: string[];
  /** The declarations presented; default the offered ones. */
  presented?: string[];
  occurredAt?: string;
  proof?: ConsentProof;
  context?: ConsentEvent["context"];
  /** Changes to the record after the proof hash was set, before the receipt is signed. */
  change?: (event: EventInput & { type: "consent" }) => void;
  /** The middleware whose key signs the receipt; default the app's. */
  signedBy?: string;
  /** The `iss` of the receipt; default the app's site. */
  issuer?: string;
}

/**
 * A consent as the middleware in front of `app` would send it: the record for a policy version,
 * the proof it names, and the middleware's receipt over the record.
 */
export async function consentOf(app: string, version: PolicyVersion, options: ConsentOptions = {}) {
  const subject = options.subject ?? "device:visitor-1";
  const person = subject.startsWith("device:") ? undefined : subject;
  const offeredIds = options.offered ?? ["newsletter", "analytics"];
  const offered: Record<string, { revision: number; block: string }> = {};
  for (const id of offeredIds) {
    const declaration = version.declarations.find((entry) => entry.id === id);
    offered[id] = { revision: declaration?.revision ?? 1, block: declaration?.block ?? h("0") };
  }
  const proof = options.proof ?? proofOf();
  const input: EventInput & { type: "consent" } = {
    v: 0,
    type: "consent",
    app,
    subject,
    ...(person === undefined
      ? {}
      : { actor: person, authority: ["consent.manage"] as ["consent.manage"] }),
    occurredAt: options.occurredAt ?? at(-1000),
    origin: "gate",
    ...(options.context === undefined ? {} : { context: options.context }),
    version: version.number,
    policy: version.root,
    offered,
    granted: (options.granted ?? ["newsletter"]).toSorted(),
    presented: (options.presented ?? offeredIds).toSorted(),
    proof: await hashProof(proof),
  };
  options.change?.(input);
  const receipt = await signConsentReceipt(input, {
    ...(await gateSigner(options.signedBy ?? app)),
    issuer: options.issuer ?? siteOrigin(app),
  });
  return { event: input, proof, receipt, id: await eventId(input) };
}

/** Sends a consent as the middleware in front of `app`. */
export async function sendConsent(
  app: TestApp,
  submission: { event: unknown; proof: unknown; receipt: string },
) {
  const { event, proof, receipt } = submission;
  return callJson<Json>(`/v1/apps/${app}/consents`, {
    gate: app,
    body: { event, proof, receipt },
  });
}

/** Records a consent for a policy version and returns its ID. Throws if core refuses it. */
export async function consent(
  app: TestApp,
  version: PolicyVersion,
  options: ConsentOptions = {},
): Promise<Hash> {
  const built = await consentOf(app, version, options);
  const response = await sendConsent(app, built);
  if (response.status !== 201) {
    throw new Error(`The consent was refused: ${JSON.stringify(response.body)}`);
  }
  return built.id;
}

/** A withdrawal as the middleware or the app would send it to `POST /v1/events`. */
export function withdrawal(
  app: string,
  subject: string,
  declarations: string[],
  origin: "gate" | "app" = "gate",
  occurredAt = at(-500),
): EventInput {
  const person = subject.startsWith("device:") ? undefined : subject;
  return {
    v: 0,
    type: "withdrawn",
    app,
    subject,
    ...(person === undefined
      ? {}
      : { actor: person, authority: ["consent.manage"] as ["consent.manage"] }),
    occurredAt,
    origin,
    declarations,
  };
}

/** Sends events to `POST /v1/events` and returns the results. */
export async function sendEvents(
  events: unknown[],
  as: { as: TestApp } | { gate: TestApp },
): Promise<{ id: string; status: string; reason?: string }[]> {
  const response = await call("/v1/events", { ...as, body: { events } });
  if (response.status !== 200) throw new Error(`Events refused: ${await response.text()}`);
  return ((await response.json()) as { results: { id: string; status: string }[] }).results;
}

/** The consent state core answers for a party. */
export async function stateOf(app: TestApp, subject: string) {
  const response = await callJson<{
    subject: string;
    policyVersion: number | null;
    consentVersion: number;
    digest: string;
    answered: { version: number; at: string } | null;
    presented: string[];
    grants: Record<
      string,
      { state: string; revision?: number; since?: string; gpc?: true; askAgain?: true }
    >;
  }>(`/v1/apps/${app}/subjects/${encodeURIComponent(subject)}/consent`, { gate: app });
  if (response.status !== 200) throw new Error(`No state: ${response.status}`);
  return response.body;
}

/** Parses an event input into the record core stores, with its ID. */
export async function stored(input: EventInput) {
  const event = v.parse(EventSchema, input);
  return { ...event, id: await eventId(event) };
}
