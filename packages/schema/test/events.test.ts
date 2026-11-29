import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  canonicalize,
  EVENT_TYPES,
  eventId,
  EventSchema,
  hasRequiredAuthority,
  hashCanonical,
  isDocumentEvent,
  isGrantEvent,
  isRequestEvent,
  parseEvent,
  REQUIRED_AUTHORITY,
  StoredEventSchema,
  verifyEventId,
  withEventId,
  type EventInput,
} from "../src/index.ts";
import { event, exampleEvent, h } from "./fixtures.ts";

const base = {
  v: 0,
  subject: "person:example/8841",
  actor: "person:example/8841",
  occurredAt: "2026-11-28T17:00:00.000Z",
  origin: "app",
} as const;

/** One valid event of every type. */
const samples: Record<(typeof EVENT_TYPES)[number], EventInput> = {
  notice_shown: {
    ...base,
    type: "notice_shown",
    authority: ["privacy.manage"],
    document: "privacy_notice",
    policy: h("e"),
  },
  accepted: {
    ...base,
    type: "accepted",
    authority: ["terms.accept"],
    document: "terms",
    policy: h("e"),
    revision: 3,
  },
  granted: exampleEvent(),
  withdrawn: { ...exampleEvent(), type: "withdrawn" },
  objected: {
    ...base,
    type: "objected",
    authority: ["privacy.manage"],
    purpose: "example/analytics",
    revision: 1,
  },
  request_export: {
    ...base,
    type: "request_export",
    authority: ["data.request"],
    origin: "core",
    request: "req_01HZX",
    deadline: "2026-12-28T17:00:00.000Z",
  },
  request_erasure: {
    ...base,
    type: "request_erasure",
    authority: ["data.request"],
    origin: "core",
    request: "req_01HZY",
    deadline: "2026-12-28T17:00:00.000Z",
    purpose: "example/newsletter",
  },
  request_completed: {
    v: 0,
    type: "request_completed",
    subject: "person:example/8841",
    occurredAt: "2026-12-01T09:00:00.000Z",
    origin: "core",
    request: "req_01HZX",
  },
};

describe("event schema (§6)", () => {
  test("accepts the example of the specification", () => {
    expect(parseEvent(exampleEvent())).toEqual({ ok: true, event: exampleEvent() });
  });

  test.each(EVENT_TYPES)("accepts a %s event", (type) => {
    const result = parseEvent(samples[type]);
    expect(result).toEqual({ ok: true, event: samples[type] });
  });

  test("there are exactly eight types", () => {
    expect(EVENT_TYPES).toHaveLength(8);
    expect(parseEvent({ ...exampleEvent(), type: "revoked" }).ok).toBe(false);
  });

  test("readers reject versions they do not know (§11)", () => {
    expect(parseEvent({ ...exampleEvent(), v: 1 }).ok).toBe(false);
    expect(parseEvent({ ...exampleEvent(), v: "0" }).ok).toBe(false);
  });

  test("a device event has no actor and no authority", () => {
    const device: EventInput = {
      v: 0,
      type: "granted",
      subject: "device:sub_3kTm",
      purpose: "cat/google/analytics",
      revision: 1,
      occurredAt: "2026-11-28T17:00:00.000Z",
      origin: "gate",
    };
    expect(parseEvent(device).ok).toBe(true);
    expect(
      parseEvent({ ...device, actor: "person:example/8841", authority: ["consent.manage"] }).ok,
    ).toBe(false);
  });

  test("actor and authority appear only together", () => {
    const { authority: _authority, ...withoutAuthority } = exampleEvent();
    const { actor: _actor, ...withoutActor } = exampleEvent();
    expect(parseEvent(withoutAuthority).ok).toBe(false);
    expect(parseEvent(withoutActor).ok).toBe(false);
  });

  test("an organisation's event is performed by a person", () => {
    const org = { ...samples.accepted, subject: "org:example/inst_5512" };
    expect(parseEvent(org).ok).toBe(true);
    expect(parseEvent({ ...org, actor: "org:example/inst_5512" }).ok).toBe(false);
    expect(parseEvent({ ...org, actor: "device:x" }).ok).toBe(false);
  });

  describe("document-level and purpose-level events", () => {
    test("purpose-level events need purpose and revision and take no document", () => {
      for (const type of ["granted", "withdrawn", "objected"] as const) {
        const sample = samples[type] as Record<string, unknown>;
        const { purpose: _purpose, ...withoutPurpose } = sample;
        const { revision: _revision, ...withoutRevision } = sample;
        expect(parseEvent(withoutPurpose).ok, type).toBe(false);
        expect(parseEvent(withoutRevision).ok, type).toBe(false);
        expect(parseEvent({ ...sample, document: "terms" }).ok, type).toBe(false);
      }
    });

    test("document-level events name a document and a policy and take no purpose", () => {
      for (const type of ["notice_shown", "accepted"] as const) {
        const sample = samples[type] as Record<string, unknown>;
        const { document: _document, ...withoutDocument } = sample;
        const { policy: _policy, ...withoutPolicy } = sample;
        expect(parseEvent(withoutDocument).ok, type).toBe(false);
        expect(parseEvent(withoutPolicy).ok, type).toBe(false);
        expect(parseEvent({ ...sample, purpose: "example/newsletter" }).ok, type).toBe(false);
        expect(parseEvent({ ...sample, purpose: "" }).ok, type).toBe(false);
      }
    });

    test("accepted names the document revision; notice_shown does not", () => {
      const { revision: _revision, ...withoutRevision } = samples.accepted as Record<
        string,
        unknown
      >;
      expect(parseEvent(withoutRevision).ok).toBe(false);
      expect(parseEvent({ ...samples.notice_shown, revision: 1 }).ok).toBe(false);
    });

    test("request events name a request; only erasure may name a purpose", () => {
      const { request: _request, ...withoutRequest } = samples.request_export as Record<
        string,
        unknown
      >;
      const { deadline: _deadline, ...withoutDeadline } = samples.request_export as Record<
        string,
        unknown
      >;
      const { purpose: _purpose, ...wholeSubject } = samples.request_erasure as Record<
        string,
        unknown
      >;
      expect(parseEvent(withoutRequest).ok).toBe(false);
      expect(parseEvent(withoutDeadline).ok).toBe(false);
      expect(parseEvent(wholeSubject).ok).toBe(true);
      expect(parseEvent({ ...samples.request_export, purpose: "example/newsletter" }).ok).toBe(
        false,
      );
      expect(parseEvent({ ...samples.request_completed, deadline: base.occurredAt }).ok).toBe(
        false,
      );
    });

    test("type guards", () => {
      const kinds = EVENT_TYPES.map((type) => {
        const sample = event(samples[type]);
        return [isGrantEvent(sample), isDocumentEvent(sample), isRequestEvent(sample)];
      });
      expect(kinds).toEqual([
        [false, true, false],
        [false, true, false],
        [true, false, false],
        [true, false, false],
        [true, false, false],
        [false, false, true],
        [false, false, true],
        [false, false, true],
      ]);
    });
  });

  describe("no IP address, user agent or free text", () => {
    test.each([
      ["ip", "203.0.113.7"],
      ["ipAddress", "2001:db8::1"],
      ["userAgent", "Mozilla/5.0"],
      ["user_agent", "Mozilla/5.0"],
      ["note", "called support"],
      ["reason", "no longer interested"],
      ["email", "jane@example.com"],
      ["name", "Jane"],
      ["id", h("a")],
      ["document", "terms"],
    ])("rejects the extra member %s on every purpose-level event", (key, value) => {
      const result = parseEvent({ ...exampleEvent(), [key]: value });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.issues.map((issue) => issue.path)).toContain(key);
    });

    test.each(EVENT_TYPES)("rejects an extra member on %s", (type) => {
      expect(parseEvent({ ...samples[type], userAgent: "Mozilla/5.0" }).ok).toBe(false);
    });

    test("rejects extra members in context", () => {
      const result = parseEvent({
        ...exampleEvent(),
        context: { locale: "de", region: "DE", ip: "203.0.113.7" },
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.issues[0]?.path).toBe("context.ip");
      expect(parseEvent({ ...exampleEvent(), context: { userAgent: "x" } }).ok).toBe(false);
    });

    test.each<[string, Record<string, unknown>]>([
      ["subject", { subject: "Jane Doe" }],
      ["subject with an email address", { subject: "person:example/jane@example.com" }],
      ["actor", { actor: "the admin" }],
      ["authority", { authority: ["admin"] }],
      ["repeated authority", { authority: ["consent.manage", "consent.manage"] }],
      ["empty authority", { authority: [] }],
      ["purpose", { purpose: "send me the newsletter" }],
      ["revision", { revision: "latest" }],
      ["revision 0", { revision: 0 }],
      ["section", { section: "Section 4" }],
      ["policy", { policy: "v2" }],
      ["occurredAt", { occurredAt: "yesterday" }],
      ["occurredAt with offset", { occurredAt: "2026-11-28T18:00:00.000+01:00" }],
      ["origin", { origin: "browser" }],
      ["locale", { context: { locale: "German (Germany)" } }],
      ["region", { context: { region: "Bavaria" } }],
      ["context", { context: "at home" }],
    ])("rejects free text in %s", (_name, change) => {
      expect(parseEvent({ ...exampleEvent(), ...change }).ok).toBe(false);
    });

    test("rejects free text in document and request", () => {
      expect(parseEvent({ ...samples.accepted, document: "Terms of Service" }).ok).toBe(false);
      expect(parseEvent({ ...samples.request_export, request: "please export my data" }).ok).toBe(
        false,
      );
    });
  });

  test("rejects what is not an object", () => {
    expect(parseEvent(null).ok).toBe(false);
    expect(parseEvent("granted").ok).toBe(false);
    expect(parseEvent([]).ok).toBe(false);
  });
});

describe("eventId (§6)", () => {
  test("is the SHA-256 of the canonical event (fixed vector)", async () => {
    expect(canonicalize(exampleEvent())).toBe(
      `{"actor":"person:example/8841","authority":["consent.manage"],"context":{"locale":"de","region":"DE"},"occurredAt":"2026-11-28T17:00:00.000Z","origin":"app","policy":"${h("e")}","purpose":"example/newsletter","revision":1,"section":"${h("5")}","subject":"person:example/8841","type":"granted","v":0}`,
    );
    expect(await eventId(exampleEvent())).toBe(
      "sha256:d273ec03a966f75b7f1158a8a1086cf4d9386166c6b4140f694c76bd422865ca",
    );
  });

  test("id is not part of the hashed content", async () => {
    const stored = await withEventId(event(exampleEvent()));
    expect(stored.id).toBe(await eventId(exampleEvent()));
    expect(await eventId(stored)).toBe(stored.id);
    expect(await eventId({ ...stored, id: h("0") })).toBe(stored.id);
    expect(stored.id).not.toBe(await hashCanonical(stored));
  });

  test("does not depend on key order", async () => {
    const reversed = Object.fromEntries(Object.entries(exampleEvent()).toReversed());
    expect(await eventId(reversed as EventInput)).toBe(await eventId(exampleEvent()));
  });

  test("every member is part of the identity", async () => {
    const id = await eventId(exampleEvent());
    const variants: EventInput[] = [
      { ...exampleEvent(), type: "withdrawn" },
      { ...exampleEvent(), occurredAt: "2026-11-28T17:00:00.001Z" },
      { ...exampleEvent(), origin: "core" },
      { ...exampleEvent(), context: { locale: "de" } },
      { ...exampleEvent(), authority: ["consent.manage", "privacy.manage"] },
    ];
    const ids = await Promise.all(variants.map((variant) => eventId(variant)));
    expect(new Set([id, ...ids]).size).toBe(variants.length + 1);
  });

  test("verifyEventId detects a changed event", async () => {
    const stored = await withEventId(event(exampleEvent()));
    expect(await verifyEventId(stored)).toBe(true);
    expect(await verifyEventId({ ...stored, origin: "core" })).toBe(false);
  });

  test("the stored form requires a well-formed id and stays strict", async () => {
    const stored = await withEventId(event(exampleEvent()));
    expect(v.is(StoredEventSchema, stored)).toBe(true);
    expect(v.is(StoredEventSchema, exampleEvent())).toBe(false);
    expect(v.is(StoredEventSchema, { ...stored, id: "9f2c" })).toBe(false);
    expect(v.is(StoredEventSchema, { ...stored, ip: "203.0.113.7" })).toBe(false);
    expect(v.is(EventSchema, stored)).toBe(false);
  });
});

describe("authority per event type", () => {
  test("mapping", () => {
    expect(REQUIRED_AUTHORITY).toEqual({
      notice_shown: null,
      accepted: "terms.accept",
      granted: "consent.manage",
      withdrawn: "consent.manage",
      objected: "privacy.manage",
      request_export: "data.request",
      request_erasure: "data.request",
      request_completed: null,
    });
  });

  test("an actor needs the scope of the event type", () => {
    expect(hasRequiredAuthority(event(exampleEvent()))).toBe(true);
    expect(hasRequiredAuthority(event({ ...exampleEvent(), authority: ["terms.accept"] }))).toBe(
      false,
    );
    expect(hasRequiredAuthority(event(samples.notice_shown))).toBe(true);
  });

  test("events without an actor need none", () => {
    expect(hasRequiredAuthority(event(samples.request_completed))).toBe(true);
    expect(hasRequiredAuthority({ type: "granted" })).toBe(true);
  });
});
