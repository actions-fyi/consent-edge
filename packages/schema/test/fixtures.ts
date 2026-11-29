import * as v from "valibot";
import {
  EventSchema,
  ManifestSchema,
  type EventInput,
  type EventRecord,
  type Hash,
  type Manifest,
  type ManifestInput,
  type StoredEvent,
} from "../src/index.ts";

/** A well-formed hash made of one hex digit repeated. */
export function h(digit: string): Hash {
  return `sha256:${digit.repeat(64)}` as Hash;
}

/** The manifest example of protocol §3, with full hashes. */
export function exampleManifest(): ManifestInput {
  return {
    v: 0,
    app: "example",
    commit: "4f1c2ab",
    purposes: [
      {
        id: "example/ai-summaries",
        class: "confidential",
        owner: "organisation",
        instrument: "confidentiality_terms",
        optional: true,
        revision: 2,
        data: { "repo.commit_titles": ["use", "share"], "repo.summary": ["store"] },
        recipients: ["anthropic"],
        retention: "P90D",
        routes: ["/api/summaries/*"],
        section: { path: "sections/ai-summaries.md", hash: h("1") },
      },
    ],
    stores: [
      {
        id: "d1:summaries",
        subjectKey: "installation_id",
        items: { "repo.summary": ["example/ai-summaries"] },
        derivedFrom: ["github:commits"],
      },
    ],
    lowering: [
      { processor: "stats.count-users", to: "aggregate", reason: "Count only, no identifiers" },
    ],
  };
}

/** Parses a manifest input, applying `change` to a copy of the example first. */
export function manifest(change: (draft: ManifestInput) => void = () => {}): Manifest {
  const draft = exampleManifest();
  change(draft);
  return v.parse(ManifestSchema, draft);
}

/** The first purpose of a manifest input. */
export function firstPurpose(draft: ManifestInput): ManifestInput["purposes"][number] {
  const purpose = draft.purposes[0];
  if (!purpose) throw new Error("No purpose");
  return purpose;
}

/** The first store of a manifest input. */
export function firstStore(draft: ManifestInput): ManifestInput["stores"][number] {
  const store = draft.stores[0];
  if (!store) throw new Error("No store");
  return store;
}

/** The event example of protocol §6, with full hashes. */
export function exampleEvent(): Extract<EventInput, { type: "granted" }> {
  return {
    v: 0,
    type: "granted",
    subject: "person:example/8841",
    actor: "person:example/8841",
    authority: ["consent.manage"],
    purpose: "example/newsletter",
    revision: 1,
    section: h("5"),
    policy: h("e"),
    occurredAt: "2026-11-28T17:00:00.000Z",
    origin: "app",
    context: { locale: "de", region: "DE" },
  };
}

/** Parses an event input. */
export function event(input: EventInput): EventRecord {
  return v.parse(EventSchema, input);
}

let counter = 0;

/**
 * A stored grant-level event with a chosen ID, for state tests. `at` is seconds after
 * 2026-11-28T17:00:00Z.
 */
export function grantEvent(
  type: "granted" | "withdrawn" | "objected",
  at: number,
  options: { id?: Hash; revision?: number; subject?: string; purpose?: string } = {},
): StoredEvent {
  counter += 1;
  return {
    id: options.id ?? (`sha256:${counter.toString(16).padStart(64, "0")}` as Hash),
    v: 0,
    type,
    subject: options.subject ?? "person:example/8841",
    purpose: options.purpose ?? "example/newsletter",
    revision: options.revision ?? 1,
    occurredAt: new Date(Date.UTC(2026, 10, 28, 17, 0, 0) + at * 1000).toISOString(),
    origin: "app",
  };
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
