import * as v from "valibot";
import {
  EventSchema,
  eventId,
  parsePrivacyMd,
  resolveJurisdiction,
  snapshotDeclarations,
  type ConsentEventInput,
  type DeclarationSnapshot,
  type EventInput,
  type EventRecord,
  type Hash,
  type Jurisdiction,
  type Policy,
  type StoredEvent,
} from "../src/index.ts";

/** A well-formed hash made of one hex digit repeated. */
export function h(digit: string): Hash {
  return `sha256:${digit.repeat(64)}` as Hash;
}

/** The example `PRIVACY.md` of protocol §3. */
export const EXAMPLE_PRIVACY_MD = `<!-- consentedge:policy
app: example
locale: en
category: performance = measurement "Performance"
-->

# Privacy policy

Example Ltd runs this site. Questions go to {{contact.name}} at {{contact.email}}.

<!-- consentedge:declaration
id: account
revision: 1
optional: false
owner: person
data: account.email = collect, store, use
retention: P2Y
cookies: session
-->

## Your account

We keep your email address to sign you in.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: performance-tracking
revision: 2
optional: true
owner: person
category: performance
jurisdiction: EU, US-CA
depends-on: account
data: usage.page_views = collect, use
recipients: example-analytics
hosts: *.analytics.example
scripts: cdn.analytics.example/tag/*.js
retention: P90D
cookies: _perf_*
storage: perf.*
deletion: host *.analytics.example = user "Sign in at Example Analytics and delete your visitor profile." https://privacy.analytics.example/delete
-->

## Performance measurement

We measure which pages are used.

{{#if jurisdiction US-CA}}
California residents can also opt out of the sale of this data.
{{/if}}

<!-- /consentedge:declaration -->
`;

/** The parsed example policy. */
export function examplePolicy(source: string = EXAMPLE_PRIVACY_MD): Policy {
  const result = parsePrivacyMd(source);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.policy;
}

/** A policy made from a list of declaration comments, each with the same one-line text. */
export function policyOf(
  declarations: readonly string[],
  header = "app: example\nlocale: en",
): string {
  const blocks = declarations.map(
    (attributes) =>
      `<!-- consentedge:declaration\n${attributes}\n-->\nText.\n<!-- /consentedge:declaration -->`,
  );
  return `<!-- consentedge:policy\n${header}\n-->\n\n# Policy\n\n${blocks.join("\n\n")}\n`;
}

/** The snapshots of the declarations of a `PRIVACY.md`. */
export async function snapshots(source: string): Promise<DeclarationSnapshot[]> {
  return snapshotDeclarations(examplePolicy(source));
}

/** Common jurisdictions. */
export const DE: Jurisdiction = resolveJurisdiction({ country: "DE" });
export const US_CA: Jurisdiction = resolveJurisdiction({ country: "US", region: "CA" });
export const JP: Jurisdiction = resolveJurisdiction({ country: "JP" });
export const UNKNOWN: Jurisdiction = resolveJurisdiction({});

/** Parses an event input. */
export function event(input: EventInput): EventRecord {
  return v.parse(EventSchema, input);
}

/** A timestamp `seconds` after 2026-11-28T17:00:00Z. */
export function at(seconds: number): string {
  return new Date(Date.UTC(2026, 10, 28, 17, 0, 0) + seconds * 1000).toISOString();
}

let counter = 0;

function nextId(): Hash {
  counter += 1;
  return `sha256:${counter.toString(16).padStart(64, "0")}` as Hash;
}

/** Options of the stored-event builders. */
export interface RecordOptions {
  id?: Hash;
  subject?: string;
  /** Declarations offered beside the granted ones. */
  declined?: readonly string[];
  revision?: number;
  version?: number;
  gpc?: boolean;
  /** Required declarations the page presented beside the offered ones. */
  required?: readonly string[];
}

/** A stored `consent` record that grants `granted` and declines `options.declined`. */
export function consented(
  granted: readonly string[],
  seconds: number,
  options: RecordOptions = {},
): Extract<StoredEvent, { type: "consent" }> {
  const subject = options.subject ?? "person:example/8841";
  const offered: Record<string, { revision: number; block: Hash }> = {};
  for (const id of [...granted, ...(options.declined ?? [])]) {
    offered[id] = { revision: options.revision ?? 1, block: h("b") };
  }
  return {
    id: options.id ?? nextId(),
    v: 0,
    type: "consent",
    app: "example",
    subject,
    ...(subject.startsWith("device:")
      ? {}
      : { actor: subject, authority: ["consent.manage" as const] }),
    occurredAt: at(seconds),
    origin: "gate",
    ...(options.gpc === undefined ? {} : { context: { gpc: options.gpc } }),
    version: options.version ?? 1,
    policy: h("e"),
    offered,
    granted: granted.toSorted(),
    presented: [...new Set([...Object.keys(offered), ...(options.required ?? [])])].toSorted(),
    proof: h("f"),
  };
}

/** A stored `withdrawn` record. */
export function withdrew(
  declarations: readonly string[],
  seconds: number,
  options: RecordOptions = {},
): Extract<StoredEvent, { type: "withdrawn" }> {
  return {
    id: options.id ?? nextId(),
    v: 0,
    type: "withdrawn",
    app: "example",
    subject: options.subject ?? "person:example/8841",
    occurredAt: at(seconds),
    origin: "gate",
    declarations: declarations.toSorted(),
  };
}

/** The consent record example of protocol §7. */
export function exampleConsent(): ConsentEventInput {
  return {
    v: 0,
    type: "consent",
    app: "example",
    subject: "person:example/8841",
    actor: "person:example/8841",
    authority: ["consent.manage"],
    occurredAt: "2026-11-28T17:00:00.000Z",
    origin: "gate",
    context: { locale: "de", region: "DE", gpc: false },
    version: 3,
    policy: h("e"),
    offered: {
      newsletter: { revision: 1, block: h("5") },
      "performance-tracking": { revision: 2, block: h("6") },
    },
    granted: ["performance-tracking"],
    presented: ["newsletter", "performance-tracking"],
    proof: h("a"),
  };
}

/** Stores an event input: parses it and computes its ID. */
export async function stored(input: EventInput): Promise<StoredEvent> {
  const parsed = event(input);
  return { ...parsed, id: await eventId(parsed) } as StoredEvent;
}

/** A deterministic pseudo-random generator (mulberry32). */
export function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A shuffled copy (Fisher-Yates) using the given generator. */
export function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j] as T, copy[i] as T];
  }
  return copy;
}
