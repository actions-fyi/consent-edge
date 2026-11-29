import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  APP_ROUTES,
  BucketParamSchema,
  buildPath,
  EntitlementsQuerySchema,
  EntitlementsResponseSchema,
  EntitlementTokenResponseSchema,
  EraseRequestSchema,
  EventsBatchRequestSchema,
  EventsBatchResponseSchema,
  ExportRequestSchema,
  ManifestCurrentResponseSchema,
  ManifestSubmitRequestSchema,
  ManifestSubmitResponseSchema,
  MAX_EVENTS_PER_BATCH,
  PolicyPublishedWebhookSchema,
  PolicyVersionApproveRequestSchema,
  PolicyVersionApproveResponseSchema,
  RequestAcceptedResponseSchema,
  RequestCreatedWebhookSchema,
  PublishedPolicyVersionsResponseSchema,
  RequestStatusReportResponseSchema,
  RequestStatusReportSchema,
  RequestStatusResponseSchema,
  ROUTES,
  SubjectEventsResponseSchema,
  SyncBucketResponseSchema,
  SyncPokeWebhookSchema,
  SyncRootResponseSchema,
  WEBHOOK_TYPES,
  WebhookSchema,
} from "../src/index.ts";
import { exampleEvent, exampleManifest, h } from "./fixtures.ts";

const at = "2026-11-28T17:00:00.000Z";
const policyVersion = {
  id: h("b"),
  version: {
    v: 0,
    document: "privacy_notice",
    locale: "de",
    region: "EU",
    sections: [h("1")],
    manifest: h("7"),
    effectiveAt: at,
  },
  state: "pending",
  revision: 1,
};

describe("route map (§7, §8, §10)", () => {
  test("every endpoint of the protocol, with its method and path", () => {
    expect(ROUTES).toEqual({
      events: { method: "POST", path: "/v1/events" },
      syncRoot: { method: "GET", path: "/v1/sync/root" },
      syncBucket: { method: "GET", path: "/v1/sync/buckets/:n" },
      subjectEvents: { method: "GET", path: "/v1/subjects/:subject/events" },
      entitlements: { method: "GET", path: "/v1/entitlements" },
      entitlementsToken: { method: "GET", path: "/v1/entitlements/token" },
      manifestSubmit: { method: "POST", path: "/v1/apps/:app/manifests" },
      manifestCurrent: { method: "GET", path: "/v1/apps/:app/manifests/current" },
      manifestBase: { method: "GET", path: "/v1/apps/:app/manifests/base" },
      policyVersionApprove: { method: "POST", path: "/v1/policy-versions/:id/approve" },
      policyVersions: { method: "GET", path: "/v1/apps/:app/policy-versions" },
      requestStatus: { method: "POST", path: "/v1/requests/:id/status" },
      jwks: { method: "GET", path: "/.well-known/jwks.json" },
    });
    expect(APP_ROUTES).toEqual({
      export: { method: "POST", path: "/export" },
      erase: { method: "POST", path: "/erase" },
      request: { method: "GET", path: "/requests/:id" },
      webhook: { method: "POST", path: "/webhooks" },
      jwks: { method: "GET", path: "/.well-known/jwks.json" },
    });
  });

  test("buildPath fills and percent-encodes parameters", () => {
    expect(buildPath(ROUTES.events)).toBe("/v1/events");
    expect(buildPath(ROUTES.syncBucket, { n: 255 })).toBe("/v1/sync/buckets/255");
    expect(buildPath(ROUTES.subjectEvents, { subject: "person:example/8841" })).toBe(
      "/v1/subjects/person%3Aexample%2F8841/events",
    );
    expect(buildPath(ROUTES.manifestCurrent, { app: "example" })).toBe(
      "/v1/apps/example/manifests/current",
    );
    expect(buildPath(ROUTES.policyVersionApprove, { id: h("a") })).toBe(
      `/v1/policy-versions/sha256%3A${"a".repeat(64)}/approve`,
    );
    expect(buildPath(APP_ROUTES.request, { id: "req_1" })).toBe("/requests/req_1");
    expect(buildPath(ROUTES.policyVersions, { app: "example" })).toBe(
      "/v1/apps/example/policy-versions",
    );
    expect(buildPath(ROUTES.requestStatus, { id: "req_1" })).toBe("/v1/requests/req_1/status");
    expect(buildPath(ROUTES.manifestBase, { app: "example" })).toBe(
      "/v1/apps/example/manifests/base",
    );
  });

  test("buildPath appends a query and skips undefined values", () => {
    expect(
      buildPath(ROUTES.entitlements, {}, { subject: "person:example/8841", org: undefined }),
    ).toBe("/v1/entitlements?subject=person%3Aexample%2F8841");
    expect(
      buildPath(ROUTES.entitlementsToken, undefined, {
        subject: "person:example/1",
        org: "org:example/2",
      }),
    ).toBe("/v1/entitlements/token?subject=person%3Aexample%2F1&org=org%3Aexample%2F2");
  });

  test("buildPath throws when a parameter is missing", () => {
    expect(() => buildPath(ROUTES.syncBucket, {} as { n: number })).toThrow(TypeError);
  });

  test("the encoded subject decodes back", () => {
    const path = buildPath(ROUTES.subjectEvents, { subject: "org:example/inst_5512" });
    expect(decodeURIComponent(path.split("/")[3] ?? "")).toBe("org:example/inst_5512");
  });
});

describe("POST /v1/events (§7)", () => {
  test("request: a batch of events without ids", () => {
    expect(v.is(EventsBatchRequestSchema, { events: [exampleEvent()] })).toBe(true);
  });

  test("request: rejects empty and oversized batches, stored events and unknown members", () => {
    expect(v.is(EventsBatchRequestSchema, { events: [] })).toBe(false);
    expect(
      v.is(EventsBatchRequestSchema, {
        events: Array.from({ length: MAX_EVENTS_PER_BATCH + 1 }, () => exampleEvent()),
      }),
    ).toBe(false);
    expect(v.is(EventsBatchRequestSchema, { events: [{ ...exampleEvent(), id: h("a") }] })).toBe(
      false,
    );
    expect(v.is(EventsBatchRequestSchema, { events: [exampleEvent()], note: "x" })).toBe(false);
    expect(v.is(EventsBatchRequestSchema, { events: [{ ...exampleEvent(), ip: "::1" }] })).toBe(
      false,
    );
  });

  test("response: one result per event", () => {
    const response = {
      results: [
        { id: h("a"), status: "stored" },
        { id: h("b"), status: "duplicate" },
        { id: h("c"), status: "rejected", reason: "missing_authority" },
      ],
    };
    expect(v.is(EventsBatchResponseSchema, response)).toBe(true);
    expect(v.is(EventsBatchResponseSchema, { results: [{ id: h("c"), status: "rejected" }] })).toBe(
      false,
    );
    expect(v.is(EventsBatchResponseSchema, { results: [{ id: "x", status: "stored" }] })).toBe(
      false,
    );
  });
});

describe("sync endpoints (§7)", () => {
  test("root: exactly 256 bucket digests", () => {
    const buckets = Array.from({ length: 256 }, () => h("0"));
    expect(v.is(SyncRootResponseSchema, { root: h("f"), buckets })).toBe(true);
    expect(v.is(SyncRootResponseSchema, { root: h("f"), buckets: buckets.slice(1) })).toBe(false);
    expect(v.is(SyncRootResponseSchema, { root: "f", buckets })).toBe(false);
  });

  test("bucket parameter: 0 to 255", () => {
    expect(v.parse(BucketParamSchema, "0")).toBe(0);
    expect(v.parse(BucketParamSchema, "255")).toBe(255);
    for (const bad of ["256", "-1", "01", "1.5", "", "ff", "1e2"]) {
      expect(v.is(BucketParamSchema, bad), bad).toBe(false);
    }
  });

  test("bucket: subjects with digests", () => {
    const response = {
      bucket: 177,
      digest: h("d"),
      subjects: [{ subject: "person:example/8841", digest: h("1") }],
    };
    expect(v.is(SyncBucketResponseSchema, response)).toBe(true);
    expect(v.is(SyncBucketResponseSchema, { ...response, bucket: 256 })).toBe(false);
    expect(
      v.is(SyncBucketResponseSchema, {
        ...response,
        subjects: [{ subject: "Jane", digest: h("1") }],
      }),
    ).toBe(false);
  });

  test("subject events: events with their ids", () => {
    const response = {
      subject: "person:example/8841",
      digest: h("d"),
      events: [{ ...exampleEvent(), id: h("a") }],
    };
    expect(v.is(SubjectEventsResponseSchema, response)).toBe(true);
    expect(v.is(SubjectEventsResponseSchema, { ...response, events: [exampleEvent()] })).toBe(
      false,
    );
  });
});

describe("entitlement endpoints (§8)", () => {
  test("query", () => {
    expect(v.is(EntitlementsQuerySchema, { subject: "device:sub_3kTm" })).toBe(true);
    expect(
      v.is(EntitlementsQuerySchema, { subject: "person:example/1", org: "org:example/2" }),
    ).toBe(true);
    expect(v.is(EntitlementsQuerySchema, {})).toBe(false);
    expect(
      v.is(EntitlementsQuerySchema, { subject: "person:example/1", org: "person:example/2" }),
    ).toBe(false);
  });

  test("response: decisions and pending prompts", () => {
    const response = {
      subject: "person:example/8841",
      org: "org:example/inst_5512",
      manifest: h("7"),
      decisions: [
        {
          purpose: "example/newsletter",
          instrument: "consent",
          revision: 2,
          entitled: false,
          reason: "consent_outdated",
          party: "subject",
        },
        {
          purpose: "example/billing",
          instrument: "legal_obligation",
          revision: 1,
          entitled: true,
          reason: "ok",
        },
      ],
      prompts: [
        { kind: "consent", purpose: "example/newsletter", revision: 2, section: h("5") },
        { kind: "acceptance", document: "terms", revision: 3, policy: h("e") },
        { kind: "notice", document: "privacy_notice", policy: h("e") },
      ],
      evaluatedAt: at,
    };
    expect(v.is(EntitlementsResponseSchema, response)).toBe(true);
    expect(v.is(EntitlementsResponseSchema, { ...response, manifest: null, decisions: [] })).toBe(
      true,
    );
    expect(v.is(EntitlementsResponseSchema, { ...response, prompts: [{ kind: "banner" }] })).toBe(
      false,
    );
    expect(
      v.is(EntitlementsResponseSchema, {
        ...response,
        decisions: [{ ...response.decisions[0], reason: "because" }],
      }),
    ).toBe(false);
  });

  test("token response", () => {
    expect(v.is(EntitlementTokenResponseSchema, { token: "a.b.c", expiresAt: at })).toBe(true);
    expect(v.is(EntitlementTokenResponseSchema, { token: "a.b.c" })).toBe(false);
  });
});

describe("manifest endpoints (§10)", () => {
  const submit = {
    manifest: exampleManifest(),
    sections: [{ hash: h("1"), text: "Wir fassen Commits zusammen." }],
    tier: "additive",
  };

  test("submit request: manifest, sections and declared tier", () => {
    expect(v.is(ManifestSubmitRequestSchema, submit)).toBe(true);
    expect(v.is(ManifestSubmitRequestSchema, { ...submit, effectiveAt: at })).toBe(true);
    expect(v.is(ManifestSubmitRequestSchema, { ...submit, tier: "major" })).toBe(false);
    expect(v.is(ManifestSubmitRequestSchema, { ...submit, sections: [{ text: "x" }] })).toBe(false);
    expect(
      v.is(ManifestSubmitRequestSchema, { ...submit, manifest: { ...exampleManifest(), v: 1 } }),
    ).toBe(false);
    const { tier: _tier, ...withoutTier } = submit;
    expect(v.is(ManifestSubmitRequestSchema, withoutTier)).toBe(false);
  });

  test("submit response: pending policy versions and review flags", () => {
    const response = {
      manifest: h("7"),
      tier: { declared: "breaking", minimum: "additive" },
      policyVersions: [policyVersion],
      review: { loweringProcessors: ["stats.count-users"] },
    };
    expect(v.is(ManifestSubmitResponseSchema, response)).toBe(true);
    expect(
      v.is(ManifestSubmitResponseSchema, {
        ...response,
        policyVersions: [{ ...policyVersion, state: "draft" }],
      }),
    ).toBe(false);
  });

  test("current manifest: the manifest and its hash", () => {
    const response = {
      manifest: exampleManifest(),
      hash: h("7"),
      publishedAt: at,
      deployment: { enabledPurposes: ["example/ai-summaries"], skewWindowSeconds: 300 },
      revisions: { "example/ai-summaries": 2, "example/retired": 1 },
    };
    expect(v.is(ManifestCurrentResponseSchema, response)).toBe(true);
    expect(v.is(ManifestCurrentResponseSchema, { ...response, hash: "77e0" })).toBe(false);
  });

  test("approve: empty request, the approved version in the response", () => {
    expect(v.is(PolicyVersionApproveRequestSchema, {})).toBe(true);
    expect(v.is(PolicyVersionApproveRequestSchema, { approver: "jane" })).toBe(false);
    const response = { ...policyVersion, state: "approved", approvedAt: at };
    expect(v.is(PolicyVersionApproveResponseSchema, response)).toBe(true);
    expect(v.is(PolicyVersionApproveResponseSchema, policyVersion)).toBe(false);
  });
});

describe("endpoints the app implements (§10)", () => {
  const request = { request: "req_01HZX", subject: "person:example/8841", deadline: at };

  test("POST /export", () => {
    expect(v.is(ExportRequestSchema, request)).toBe(true);
    expect(v.is(ExportRequestSchema, { ...request, purpose: "example/newsletter" })).toBe(false);
    expect(v.is(ExportRequestSchema, { ...request, subject: "jane@example.com" })).toBe(false);
    expect(v.is(RequestAcceptedResponseSchema, { id: "exp-42" })).toBe(true);
    expect(v.is(RequestAcceptedResponseSchema, {})).toBe(false);
  });

  test("POST /erase: a subject's data, or the data of one purpose", () => {
    expect(v.is(EraseRequestSchema, request)).toBe(true);
    expect(v.is(EraseRequestSchema, { ...request, purpose: "example/newsletter" })).toBe(true);
    expect(v.is(EraseRequestSchema, { ...request, purpose: "everything" })).toBe(false);
    expect(v.is(EraseRequestSchema, { ...request, reason: "user asked" })).toBe(false);
  });

  test("GET /requests/{id}: status, and a download link for exports", () => {
    expect(
      v.is(RequestStatusResponseSchema, { id: "exp-42", kind: "export", status: "pending" }),
    ).toBe(true);
    expect(
      v.is(RequestStatusResponseSchema, {
        id: "exp-42",
        kind: "export",
        status: "completed",
        completedAt: at,
        download: { url: "https://app.example/exports/42.zip", expiresAt: at },
      }),
    ).toBe(true);
    expect(v.is(RequestStatusResponseSchema, { id: "x", kind: "erasure", status: "done" })).toBe(
      false,
    );
    expect(
      v.is(RequestStatusResponseSchema, {
        id: "x",
        kind: "export",
        status: "completed",
        download: { url: "not a url", expiresAt: at },
      }),
    ).toBe(false);
  });

  test("POST /v1/requests/{id}/status: the app's report and core's answer", () => {
    expect(RequestStatusReportSchema).toBe(RequestStatusResponseSchema);
    const answer = { id: "r1", kind: "export", status: "completed", deadline: at };
    expect(v.is(RequestStatusReportResponseSchema, { ...answer, completedAt: at })).toBe(true);
    expect(
      v.is(RequestStatusReportResponseSchema, {
        ...answer,
        status: "in_progress",
        completedAt: null,
      }),
    ).toBe(true);
    expect(v.is(RequestStatusReportResponseSchema, answer)).toBe(false);
  });

  test("GET /v1/apps/{app}/policy-versions: the versions in force", () => {
    const version = {
      policy: h("a"),
      document: "terms",
      locale: "en",
      region: "EU",
      revision: 2,
      manifest: h("b"),
      effectiveAt: at,
      tier: "breaking",
      noticeFrom: at,
    };
    expect(v.is(PublishedPolicyVersionsResponseSchema, { policyVersions: [] })).toBe(true);
    expect(v.is(PublishedPolicyVersionsResponseSchema, { policyVersions: [version] })).toBe(true);
    expect(
      v.is(PublishedPolicyVersionsResponseSchema, {
        policyVersions: [{ ...version, revision: 0 }],
      }),
    ).toBe(false);
  });
});

describe("webhooks from core to the app (§10)", () => {
  const envelope = { v: 0, id: "d_1", sentAt: at };
  const poke = { ...envelope, type: "sync.poke", subjects: ["person:example/8841"] };
  const published = {
    ...envelope,
    type: "policy.published",
    policy: h("e"),
    document: "privacy_notice",
    locale: "de",
    region: "EU",
    revision: 2,
    manifest: h("7"),
    effectiveAt: at,
    tier: "additive",
    noticeFrom: at,
  };
  const created = {
    ...envelope,
    type: "request.created",
    request: "req_01HZX",
    kind: "erasure",
    subject: "person:example/8841",
    purpose: "example/newsletter",
    deadline: "2026-12-28T17:00:00.000Z",
  };

  test("the three events", () => {
    expect(WEBHOOK_TYPES).toEqual(["sync.poke", "policy.published", "request.created"]);
    expect(v.is(SyncPokeWebhookSchema, poke)).toBe(true);
    expect(v.is(PolicyPublishedWebhookSchema, published)).toBe(true);
    expect(v.is(RequestCreatedWebhookSchema, created)).toBe(true);
  });

  test("the union is discriminated by type", () => {
    for (const body of [poke, published, created]) {
      expect(v.parse(WebhookSchema, body)).toEqual(body);
    }
    expect(v.is(WebhookSchema, { ...poke, type: "sync.done" })).toBe(false);
    expect(v.is(WebhookSchema, { ...created, type: "sync.poke" })).toBe(false);
  });

  test("readers reject versions they do not know, and malformed members", () => {
    expect(v.is(WebhookSchema, { ...poke, v: 1 })).toBe(false);
    expect(v.is(WebhookSchema, { ...poke, subjects: ["Jane"] })).toBe(false);
    expect(v.is(WebhookSchema, { ...published, policy: "e4b1" })).toBe(false);
    expect(v.is(WebhookSchema, { ...created, kind: "rectification" })).toBe(false);
    const { id: _id, ...withoutId } = poke;
    expect(v.is(WebhookSchema, withoutId)).toBe(false);
  });
});
