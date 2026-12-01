import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  EVENT_TYPES,
  eventId,
  EventSchema,
  hasRequiredAuthority,
  isConsentEvent,
  isRequestEvent,
  MAX_DECLARATIONS_PER_EVENT,
  parseEvent,
  recordRefusal,
  REQUIRED_AUTHORITY,
  StoredEventSchema,
  verifyEventId,
  withEventId,
  type EventInput,
} from "../src/index.ts";
import { event, exampleConsent, h } from "./fixtures.ts";

const base = {
  v: 0,
  app: "example",
  subject: "person:example/8841",
  occurredAt: "2026-11-28T17:00:00.000Z",
  origin: "gate",
} as const;
const acting = { actor: "person:example/8841", authority: ["consent.manage" as const] };

const EXAMPLES: Record<(typeof EVENT_TYPES)[number], EventInput> = {
  consent: exampleConsent(),
  withdrawn: { ...base, type: "withdrawn", declarations: ["newsletter", "performance-tracking"] },
  merged: {
    ...base,
    ...acting,
    type: "merged",
    from: "device:sub_3kTm",
    carried: {
      newsletter: {
        revision: 1,
        version: 3,
        policy: h("e"),
        block: h("5"),
        consent: h("c"),
        givenAt: "2026-11-01T10:00:00.000Z",
      },
    },
  },
  request_export: {
    ...base,
    type: "request_export",
    request: "req_1",
    deadline: "2026-12-28T17:00:00.000Z",
  },
  request_erasure: {
    ...base,
    type: "request_erasure",
    request: "req_2",
    deadline: "2026-12-28T17:00:00.000Z",
    declaration: "newsletter",
  },
  request_completed: { ...base, origin: "core", type: "request_completed", request: "req_1" },
};

function issuesOf(input: unknown): string[] {
  const result = parseEvent(input);
  return result.ok ? [] : result.issues.map((issue) => issue.path);
}

describe("event schema (§7)", () => {
  test("there are exactly six types", () => {
    expect(EVENT_TYPES).toEqual([
      "consent",
      "withdrawn",
      "merged",
      "request_export",
      "request_erasure",
      "request_completed",
    ]);
  });

  test.each(EVENT_TYPES)("accepts a %s event", (type) => {
    expect(parseEvent(EXAMPLES[type])).toEqual({ ok: true, event: EXAMPLES[type] });
  });

  test("readers reject versions and types they do not know", () => {
    expect(issuesOf({ ...EXAMPLES.withdrawn, v: 1 })).toEqual(["v"]);
    expect(issuesOf({ ...EXAMPLES.withdrawn, type: "granted" })).toEqual(["type"]);
    expect(issuesOf({ ...EXAMPLES.withdrawn, type: "notice_shown" })).toEqual(["type"]);
    expect(parseEvent(null).ok).toBe(false);
    expect(parseEvent("consent").ok).toBe(false);
  });

  test.each<[string, Record<string, unknown>]>([
    ["an IP address", { ip: "203.0.113.7" }],
    ["a user agent", { userAgent: "Mozilla/5.0" }],
    ["free text", { note: "asked by phone" }],
    ["the trace itself", { trace: "m1,2,3" }],
  ])("an event cannot carry %s", (_name, extra) => {
    for (const type of EVENT_TYPES) {
      expect(parseEvent({ ...EXAMPLES[type], ...extra }).ok, type).toBe(false);
    }
    expect(parseEvent({ ...exampleConsent(), context: { locale: "de", ...extra } }).ok).toBe(false);
  });

  test("the context is locale, place and the GPC signal, nothing else", () => {
    expect(parseEvent({ ...exampleConsent(), context: {} }).ok).toBe(true);
    expect(parseEvent({ ...exampleConsent(), context: { region: "US-CA", gpc: true } }).ok).toBe(
      true,
    );
    expect(issuesOf({ ...exampleConsent(), context: { region: "California" } })).toEqual([
      "context.region",
    ]);
    expect(issuesOf({ ...exampleConsent(), context: { gpc: "1" } })).toEqual(["context.gpc"]);
  });

  test("a device has no actor; actor and authority appear only together", () => {
    const device = { ...exampleConsent(), subject: "device:sub_3kTm" };
    expect(parseEvent(device).ok).toBe(false);
    const { actor: _actor, authority: _authority, ...anonymous } = device;
    expect(parseEvent(anonymous).ok).toBe(true);
    const { authority: _dropped, ...withoutAuthority } = exampleConsent();
    expect(parseEvent(withoutAuthority).ok).toBe(false);
    expect(parseEvent({ ...exampleConsent(), actor: "org:example/1" }).ok).toBe(false);
    expect(parseEvent({ ...exampleConsent(), authority: [] }).ok).toBe(false);
    expect(
      parseEvent({ ...exampleConsent(), authority: ["consent.manage", "consent.manage"] }).ok,
    ).toBe(false);
  });

  test("an organisation's consent is given by a person acting for it", () => {
    expect(parseEvent({ ...exampleConsent(), subject: "org:example/inst_5512" }).ok).toBe(true);
  });

  test("subject and actor belong to the event's app", () => {
    expect(parseEvent({ ...exampleConsent(), app: "other" }).ok).toBe(false);
    expect(parseEvent({ ...exampleConsent(), actor: "person:other/1" }).ok).toBe(false);
    expect(parseEvent({ ...EXAMPLES.withdrawn, subject: "device:x", app: "other" }).ok).toBe(true);
  });

  test("a consent names the version, what was offered, what was granted and its proof", () => {
    const consent = exampleConsent();
    for (const member of [
      "version",
      "policy",
      "offered",
      "granted",
      "presented",
      "proof",
    ] as const) {
      const { [member]: _removed, ...rest } = consent;
      expect(issuesOf(rest), member).toEqual([member]);
    }
    expect(parseEvent({ ...consent, granted: [] }).ok).toBe(true);
    expect(parseEvent({ ...consent, granted: ["newsletter", "performance-tracking"] }).ok).toBe(
      true,
    );
    expect(parseEvent({ ...consent, granted: ["performance-tracking", "newsletter"] }).ok).toBe(
      false,
    );
    expect(parseEvent({ ...consent, granted: ["other"] }).ok).toBe(false);
    // A page may present only required declarations: it then offers nothing.
    expect(parseEvent({ ...consent, offered: {}, granted: [] }).ok).toBe(true);
    expect(parseEvent({ ...consent, offered: {}, granted: [], presented: [] }).ok).toBe(false);
    // What is offered is presented; a required declaration is presented without being offered.
    expect(parseEvent({ ...consent, presented: ["newsletter"] }).ok).toBe(false);
    expect(
      parseEvent({ ...consent, presented: ["account", "newsletter", "performance-tracking"] }).ok,
    ).toBe(true);
    expect(parseEvent({ ...consent, presented: ["performance-tracking", "newsletter"] }).ok).toBe(
      false,
    );
    expect(
      parseEvent({
        ...consent,
        offered: { newsletter: { revision: 1, block: h("5"), text: "x" } },
        granted: [],
      }).ok,
    ).toBe(false);
    expect(
      issuesOf({
        ...consent,
        offered: { "Not An ID": { revision: 1, block: h("5") } },
        granted: [],
      }),
    ).not.toEqual([]);
    expect(issuesOf({ ...consent, version: 0 })).toEqual(["version"]);
    expect(issuesOf({ ...consent, proof: "trace" })).toEqual(["proof"]);
  });

  test("a consent offers at most 256 declarations", () => {
    const offered: Record<string, { revision: number; block: string }> = {};
    for (let index = 0; index <= MAX_DECLARATIONS_PER_EVENT; index++) {
      offered[`d${index}`] = { revision: 1, block: h("5") };
    }
    expect(parseEvent({ ...exampleConsent(), offered, granted: [] }).ok).toBe(false);
  });

  test("a withdrawal is its own record and lists what is withdrawn", () => {
    expect(parseEvent({ ...EXAMPLES.withdrawn, declarations: [] }).ok).toBe(false);
    expect(parseEvent({ ...EXAMPLES.withdrawn, declarations: ["b", "a"] }).ok).toBe(false);
    expect(parseEvent({ ...EXAMPLES.withdrawn, version: 3 }).ok).toBe(false);
  });

  test("a merge is recorded for a person and links a device", () => {
    expect(parseEvent({ ...EXAMPLES.merged, from: "person:example/1" }).ok).toBe(false);
    expect(parseEvent({ ...EXAMPLES.merged, subject: "org:example/1" }).ok).toBe(false);
    expect(parseEvent({ ...EXAMPLES.merged, carried: {} }).ok).toBe(true);
    const { carried: _carried, ...withoutCarried } = EXAMPLES.merged as Record<string, unknown>;
    expect(issuesOf(withoutCarried)).toEqual(["carried"]);
  });

  test("requests", () => {
    const { declaration: _declaration, ...whole } = EXAMPLES.request_erasure as Record<
      string,
      unknown
    >;
    expect(parseEvent(whole).ok).toBe(true);
    expect(parseEvent({ ...EXAMPLES.request_export, declaration: "newsletter" }).ok).toBe(false);
    expect(issuesOf({ ...EXAMPLES.request_export, request: "a b" })).toEqual(["request"]);
    expect(isRequestEvent(event(EXAMPLES.request_export))).toBe(true);
    expect(isRequestEvent(event(EXAMPLES.consent))).toBe(false);
  });

  test("consent, withdrawal and merge make a consent version", () => {
    expect(EVENT_TYPES.filter((type) => isConsentEvent({ type }))).toEqual([
      "consent",
      "withdrawn",
      "merged",
    ]);
  });
});

describe("eventId (§7)", () => {
  test("is the SHA-256 of the canonical event (fixed vector)", async () => {
    expect(await eventId(exampleConsent())).toBe(
      "sha256:b37edb2aab800067a7e78704e9116f09d26c768f948c163f379a14906de2e993",
    );
  });

  test("id is not part of the hashed content, and key order does not matter", async () => {
    const stored = await withEventId(event(exampleConsent()));
    expect(await eventId(stored)).toBe(stored.id);
    expect(await verifyEventId(stored)).toBe(true);
    const reversed = Object.fromEntries(Object.entries(exampleConsent()).toReversed());
    expect(await eventId(reversed as EventInput)).toBe(stored.id);
  });

  test("every member is part of the identity, the proof included", async () => {
    const id = await eventId(exampleConsent());
    const changes: Partial<ReturnType<typeof exampleConsent>>[] = [
      { subject: "person:example/8842", actor: "person:example/8842" },
      { occurredAt: "2026-11-28T17:00:00.001Z" },
      { version: 4 },
      { policy: h("d") },
      { granted: [] },
      { proof: h("b") },
      { context: { locale: "de", region: "DE", gpc: true } },
      { offered: { ...exampleConsent().offered, newsletter: { revision: 2, block: h("5") } } },
    ];
    for (const change of changes) {
      expect(await eventId({ ...exampleConsent(), ...change }), JSON.stringify(change)).not.toBe(
        id,
      );
    }
  });

  test("verifyEventId detects a changed event; the stored form stays strict", async () => {
    const stored = await withEventId(event(exampleConsent()));
    expect(await verifyEventId({ ...stored, granted: [] } as typeof stored)).toBe(false);
    expect(v.is(StoredEventSchema, stored)).toBe(true);
    expect(v.is(StoredEventSchema, { ...stored, id: "abc" })).toBe(false);
    expect(v.is(StoredEventSchema, { ...stored, ip: "203.0.113.7" })).toBe(false);
    expect(v.is(EventSchema, stored)).toBe(false);
  });
});

describe("authority and who may record what (§7)", () => {
  test("the scope each type needs", () => {
    expect(REQUIRED_AUTHORITY).toEqual({
      consent: "consent.manage",
      withdrawn: "consent.manage",
      merged: "consent.manage",
      request_export: "data.request",
      request_erasure: "data.request",
      request_completed: null,
    });
    expect(hasRequiredAuthority(event(exampleConsent()))).toBe(true);
    expect(
      hasRequiredAuthority({
        type: "consent",
        actor: "person:example/1",
        authority: ["data.request"],
      }),
    ).toBe(false);
    expect(hasRequiredAuthority({ type: "consent" })).toBe(true);
    expect(
      hasRequiredAuthority({
        type: "request_completed",
        actor: "person:example/1",
        authority: ["data.request"],
      }),
    ).toBe(true);
  });

  const declarations = [
    { id: "account", optional: false, owner: "person" as const },
    { id: "newsletter", optional: true, owner: "person" as const },
    { id: "team-insights", optional: true, owner: "organisation" as const },
  ];
  const person = "person:example/8841";
  const consent = (overrides: Record<string, unknown> = {}) => ({
    type: "consent" as const,
    origin: "gate" as const,
    subject: person,
    actor: person,
    offered: { newsletter: {} },
    ...overrides,
  });

  test("nothing speaks against a person's own consent on the middleware's page", () => {
    expect(recordRefusal(consent(), declarations)).toBeNull();
    expect(recordRefusal(consent({ origin: "core" }), declarations)).toBeNull();
    expect(
      recordRefusal(consent({ subject: "device:x", actor: undefined }), declarations),
    ).toBeNull();
  });

  test.each<[string, Record<string, unknown>, string]>([
    ["an app cannot record a consent", { origin: "app" }, "origin_not_allowed"],
    ["nobody consents for a person", { actor: "person:example/1" }, "not_the_data_subject"],
    ["a consent without anybody", { actor: undefined }, "not_the_data_subject"],
    [
      "an organisation needs a representative",
      { subject: "org:example/1", actor: undefined, offered: { "team-insights": {} } },
      "actor_required",
    ],
    ["an unknown declaration", { offered: { other: {} } }, "unknown_declaration"],
    ["a required declaration", { offered: { account: {} } }, "not_optional"],
    [
      "a person cannot consent for an organisation's data",
      { offered: { "team-insights": {} } },
      "wrong_party_kind",
    ],
    [
      "an organisation cannot consent for a person's data",
      { subject: "org:example/1", offered: { newsletter: {} } },
      "wrong_party_kind",
    ],
  ])("%s", (_name, overrides, refusal) => {
    expect(recordRefusal(consent(overrides), declarations)).toBe(refusal);
  });

  test("a representative consents for the organisation", () => {
    expect(
      recordRefusal(
        consent({ subject: "org:example/1", offered: { "team-insights": {} } }),
        declarations,
      ),
    ).toBeNull();
  });

  test("merges and withdrawals", () => {
    const merged = {
      type: "merged" as const,
      origin: "gate" as const,
      subject: person,
      actor: person,
    };
    expect(recordRefusal(merged)).toBeNull();
    expect(recordRefusal({ ...merged, origin: "app" })).toBe("origin_not_allowed");
    expect(recordRefusal({ ...merged, actor: "person:example/1" })).toBe("not_the_data_subject");
    const withdrawn = { type: "withdrawn" as const, origin: "app" as const, subject: person };
    expect(recordRefusal({ ...withdrawn, declarations: ["newsletter"] }, declarations)).toBeNull();
    expect(recordRefusal({ ...withdrawn, declarations: ["account"] }, declarations)).toBe(
      "not_optional",
    );
    expect(recordRefusal({ ...withdrawn, declarations: ["gone"] }, declarations)).toBe(
      "unknown_declaration",
    );
    expect(recordRefusal({ ...withdrawn, declarations: ["gone"] })).toBeNull();
    expect(recordRefusal({ type: "request_export", origin: "app", subject: person })).toBeNull();
  });
});
