import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  APP_ROUTES,
  buildPath,
  DEFAULT_SITE_SETTINGS,
  periodsProblem,
  ConsentProofResponseSchema,
  ConsentRequestSchema,
  ConsentResponseSchema,
  ConsentStateResponseSchema,
  CspReportsRequestSchema,
  DriftRequestSchema,
  EraseRequestSchema,
  EVENT_REJECTION_REASONS,
  EventsBatchRequestSchema,
  EventsBatchResponseSchema,
  FindingsRequestSchema,
  isTransientRejection,
  MAX_EVENTS_PER_BATCH,
  MAX_REPORT_ENTRIES,
  MergeRequestSchema,
  MergeResponseSchema,
  PolicyApproveRequestSchema,
  PolicyAuthoredRequestSchema,
  PolicyInForceResponseSchema,
  PolicyObservedRequestSchema,
  PolicyObservedResponseSchema,
  PolicyVersionRecordSchema,
  PolicyVersionsResponseSchema,
  PROBLEM_CODES,
  ReportResponseSchema,
  ROUTES,
  snapshotDeclarations,
  policyHashes,
  WEBHOOK_TYPES,
  WebhookSchema,
  chosenRegionRules,
  REGION_RULES,
  resolveJurisdiction,
  renderVariables,
  rightsSectionOf,
  rightsVariablesOf,
  SiteSettingsSchema,
} from "../src/index.ts";
import { at, consented, EXAMPLE_PRIVACY_MD, exampleConsent, examplePolicy, h } from "./fixtures.ts";

const proof = {
  v: 0,
  surface: "consent_page",
  trace: "k4200,e",
  dropped: 0,
  summary: {
    durationMs: 4200,
    samples: 1,
    pointerMoves: 0,
    touchMoves: 0,
    scrolls: 0,
    keys: 1,
    longestGapMs: 4200,
    maxScrollY: 0,
    inputs: ["keyboard"],
  },
  viewport: { width: 1280, height: 720 },
  policyEnd: 600,
  endReached: true,
  button: {
    id: "allow_selected",
    text: "Allow selected",
    rect: { x: 280, y: 610, width: 160, height: 40 },
  },
  activation: "keyboard",
  landing: null,
  pressedAt: 4200,
  page: "0123456789abcdef0123456789abcdef",
};

const state = {
  subject: "person:example/8841",
  policyVersion: 3,
  consentVersion: 1,
  digest: h("d"),
  answered: { version: 3, at: at(0) },
  presented: ["performance-tracking"],
  grants: { "performance-tracking": { state: "granted", revision: 2, since: at(0) } },
};

async function version() {
  const policy = examplePolicy();
  return {
    v: 0,
    app: "example",
    number: 3,
    source: "served",
    locale: "en",
    root: (await policyHashes(policy)).root,
    categories: policy.categories,
    declarations: await snapshotDeclarations(policy),
    ownSection: 1,
    variables: { "contact.name": "Ada", "contact.email": "ada@example.org" },
    state: "in_force",
    tier: "additive",
    comparedWith: 2,
    createdAt: at(0),
    approvedAt: at(10),
    effectiveAt: at(10),
  };
}

describe("routes (§11)", () => {
  test("one map of what core offers", () => {
    expect(
      Object.fromEntries(
        Object.entries(ROUTES).map(([name, route]) => [name, `${route.method} ${route.path}`]),
      ),
    ).toEqual({
      events: "POST /v1/events",
      syncRoot: "GET /v1/sync/root",
      syncBucket: "GET /v1/sync/buckets/:n",
      subjectEvents: "GET /v1/subjects/:subject/events",
      policyObserved: "POST /v1/apps/:app/policy/observed",
      policyInForce: "GET /v1/apps/:app/policy",
      siteSettings: "GET /v1/apps/:app/settings",
      policyVersions: "GET /v1/apps/:app/policy/versions",
      policyVersion: "GET /v1/apps/:app/policy/versions/:number",
      policyAuthored: "POST /v1/apps/:app/policy/authored",
      policyApprove: "POST /v1/apps/:app/policy/versions/:number/approve",
      policyReject: "POST /v1/apps/:app/policy/versions/:number/reject",
      consents: "POST /v1/apps/:app/consents",
      consentProof: "GET /v1/apps/:app/consents/:id/proof",
      consentState: "GET /v1/apps/:app/subjects/:subject/consent",
      merges: "POST /v1/apps/:app/merges",
      findings: "POST /v1/apps/:app/findings",
      drift: "POST /v1/apps/:app/drift",
      cspReports: "POST /v1/apps/:app/csp-reports",
      requestStatus: "POST /v1/requests/:id/status",
      deletionTasks: "POST /v1/apps/:app/deletion-tasks",
      deletionTaskList: "GET /v1/apps/:app/deletion-tasks",
      deletionTaskDone: "POST /v1/apps/:app/deletion-tasks/:id/done",
      waiting: "POST /v1/apps/:app/waiting",
      jwks: "GET /.well-known/jwks.json",
    });
  });

  test("nothing is left of what served repository-to-backend traffic", () => {
    const paths = [...Object.values(ROUTES), ...Object.values(APP_ROUTES)]
      .map((route) => route.path)
      .join(" ");
    expect(paths).not.toMatch(/manifest|entitlements/);
    expect(Object.keys(ROUTES).join(" ")).not.toMatch(/manifest|entitlement/i);
    expect(PROBLEM_CODES.join(" ")).not.toMatch(/manifest|tier/);
  });

  test("what the app implements", () => {
    expect(Object.keys(APP_ROUTES)).toEqual(["export", "erase", "request", "webhook", "jwks"]);
  });

  test("buildPath fills and encodes parameters", () => {
    expect(buildPath(ROUTES.consentState, { app: "example", subject: "person:example/8841" })).toBe(
      "/v1/apps/example/subjects/person%3Aexample%2F8841/consent",
    );
    expect(buildPath(ROUTES.policyVersion, { app: "example", number: 3 })).toBe(
      "/v1/apps/example/policy/versions/3",
    );
    expect(buildPath(ROUTES.consentProof, { app: "example", id: h("a") })).toBe(
      `/v1/apps/example/consents/sha256%3A${"a".repeat(64)}/proof`,
    );
    expect(buildPath(ROUTES.syncRoot, {}, { app: "example", none: undefined })).toBe(
      "/v1/sync/root?app=example",
    );
    expect(() => buildPath(ROUTES.merges, {} as { app: string })).toThrow(TypeError);
  });
});

describe("policy endpoints (§6, §11)", () => {
  test("the middleware reports the PRIVACY.md it read", async () => {
    expect(
      v.is(PolicyObservedRequestSchema, { content: EXAMPLE_PRIVACY_MD, observedAt: at(0) }),
    ).toBe(true);
    expect(v.is(PolicyObservedRequestSchema, { content: EXAMPLE_PRIVACY_MD })).toBe(false);
    expect(
      v.is(PolicyObservedRequestSchema, { content: "x".repeat(1_000_001), observedAt: at(0) }),
    ).toBe(false);
    expect(
      v.is(PolicyObservedRequestSchema, { content: "", observedAt: at(0), commit: "4f1c2ab" }),
    ).toBe(false);
    const known = await version();
    for (const status of ["known", "created"]) {
      expect(v.is(PolicyObservedResponseSchema, { status, version: known })).toBe(true);
    }
    expect(
      v.is(PolicyObservedResponseSchema, {
        status: "invalid",
        issues: [{ code: "missing_header", line: 1, message: "Expected a header" }],
      }),
    ).toBe(true);
    expect(v.is(PolicyAuthoredRequestSchema, { content: EXAMPLE_PRIVACY_MD })).toBe(true);
  });

  test("the policy in force comes with its text and the filled variables", async () => {
    const response = { version: await version(), content: EXAMPLE_PRIVACY_MD, pending: 4 };
    expect(v.is(PolicyInForceResponseSchema, response)).toBe(true);
    expect(v.is(PolicyInForceResponseSchema, { ...response, pending: null })).toBe(true);
    const parsed = v.parse(PolicyInForceResponseSchema, response);
    expect(parsed.version.variables).toEqual({
      "contact.name": "Ada",
      "contact.email": "ada@example.org",
    });
    expect(
      v.is(PolicyVersionRecordSchema, { version: await version(), content: EXAMPLE_PRIVACY_MD }),
    ).toBe(true);
    expect(v.is(PolicyVersionsResponseSchema, { versions: [await version()] })).toBe(true);
  });

  test("an approval carries the variable values", () => {
    expect(v.is(PolicyApproveRequestSchema, { variables: { "contact.name": "Ada" } })).toBe(true);
    expect(v.is(PolicyApproveRequestSchema, { variables: {}, effectiveAt: at(100) })).toBe(true);
    expect(v.is(PolicyApproveRequestSchema, {})).toBe(false);
    expect(v.is(PolicyApproveRequestSchema, { variables: { "Bad Name": "x" } })).toBe(false);
  });
});

describe("consent endpoints (§7, §11)", () => {
  test("a consent is recorded with its proof and the receipt", () => {
    const request = { event: exampleConsent(), proof, receipt: "a.b.c" };
    expect(v.is(ConsentRequestSchema, request)).toBe(true);
    for (const member of ["event", "proof", "receipt"] as const) {
      const { [member]: _removed, ...rest } = request;
      expect(v.is(ConsentRequestSchema, rest), member).toBe(false);
    }
    const { id: _id, ...withdrawal } = {
      ...consented([], 0),
      type: "withdrawn",
      declarations: ["a"],
    };
    expect(v.is(ConsentRequestSchema, { ...request, event: withdrawal })).toBe(false);
    expect(v.is(ConsentRequestSchema, { ...request, proof: { ...proof, userAgent: "x" } })).toBe(
      false,
    );
    expect(v.is(ConsentRequestSchema, { ...request, ip: "203.0.113.7" })).toBe(false);
    expect(v.is(ConsentResponseSchema, { id: h("1"), status: "stored", state })).toBe(true);
    expect(v.is(ConsentResponseSchema, { id: h("1"), status: "duplicate", state })).toBe(true);
    expect(v.is(ConsentProofResponseSchema, { id: h("1"), proof, receipt: "a.b.c" })).toBe(true);
  });

  test("a party's consent state", () => {
    expect(v.is(ConsentStateResponseSchema, state)).toBe(true);
    expect(
      v.is(ConsentStateResponseSchema, { ...state, grants: { x: { state: "accepted" } } }),
    ).toBe(false);
  });

  test("events that need no proof go in batches; a consent does not", () => {
    const { id: _id, ...withdrawal } = {
      ...consented([], 0),
      type: "withdrawn" as const,
      declarations: ["a"],
    };
    const {
      offered: _o,
      granted: _g,
      presented: _pre,
      proof: _p,
      version: _v,
      policy: _pol,
      ...event
    } = withdrawal;
    expect(v.is(EventsBatchRequestSchema, { events: [event] })).toBe(true);
    expect(v.is(EventsBatchRequestSchema, { events: [] })).toBe(false);
    expect(MAX_EVENTS_PER_BATCH).toBe(500);
    expect(EVENT_REJECTION_REASONS).toContain("proof_required");
    expect(isTransientRejection("in_the_future")).toBe(true);
    expect(isTransientRejection("unknown_declaration")).toBe(true);
    expect(isTransientRejection("proof_required")).toBe(false);
    expect(
      v.is(EventsBatchResponseSchema, {
        results: [
          { id: h("1"), status: "stored" },
          { id: h("2"), status: "rejected", reason: "proof_required" },
        ],
      }),
    ).toBe(true);
    expect(
      v.is(EventsBatchResponseSchema, {
        results: [{ id: h("2"), status: "rejected", reason: "unknown_purpose" }],
      }),
    ).toBe(false);
  });

  test("identity merge: ask, then answer", () => {
    const request = {
      anonymous: "device:sub_3kTm",
      account: "person:example/8841",
      occurredAt: at(0),
    };
    expect(v.is(MergeRequestSchema, request)).toBe(true);
    expect(
      v.is(MergeRequestSchema, {
        ...request,
        answer: { event: exampleConsent(), proof, receipt: "a.b.c" },
      }),
    ).toBe(true);
    expect(v.is(MergeRequestSchema, { ...request, account: "org:example/1" })).toBe(false);
    expect(v.is(MergeRequestSchema, { ...request, anonymous: "person:example/1" })).toBe(false);
    expect(
      v.is(MergeResponseSchema, {
        status: "conflict",
        conflicts: [
          {
            declaration: "ads",
            kind: "withdrawal_against_grant",
            anonymous: "granted",
            account: "withdrawn",
          },
        ],
        carry: ["perf"],
      }),
    ).toBe(true);
    expect(
      v.is(MergeResponseSchema, { status: "merged", events: [consented(["a"], 0)], state }),
    ).toBe(true);
    expect(v.is(MergeResponseSchema, { status: "asked" })).toBe(false);
  });
});

describe("report endpoints (§11, §12)", () => {
  const finding = {
    kind: "cookie",
    decision: "unknown",
    name: "_ga",
    where: { path: "/", source: "set_cookie" },
    count: 1,
    seenAt: at(0),
  };

  test("findings, drift and CSP reports go in batches", () => {
    expect(v.is(FindingsRequestSchema, { findings: [finding] })).toBe(true);
    expect(v.is(FindingsRequestSchema, { findings: [] })).toBe(false);
    expect(
      v.is(FindingsRequestSchema, {
        findings: Array.from({ length: MAX_REPORT_ENTRIES + 1 }, () => finding),
      }),
    ).toBe(false);
    expect(v.is(FindingsRequestSchema, { findings: [{ ...finding, value: "secret" }] })).toBe(
      false,
    );
    expect(
      v.is(DriftRequestSchema, {
        reports: [
          {
            kind: "processed_unmapped",
            method: "GET",
            path: "/shop/:id",
            declarations: ["ads"],
            policyVersion: 3,
            count: 2,
            seenAt: at(0),
          },
        ],
      }),
    ).toBe(true);
    expect(
      v.is(CspReportsRequestSchema, {
        reports: [
          { directive: "connect-src", host: "tracker.test", page: "/shop", enforced: false },
        ],
        receivedAt: at(0),
      }),
    ).toBe(true);
    expect(
      v.is(CspReportsRequestSchema, {
        reports: [
          { directive: "connect-src", host: "tracker.test", page: "/shop?x=1", enforced: false },
        ],
        receivedAt: at(0),
      }),
    ).toBe(false);
    expect(v.is(ReportResponseSchema, { accepted: 1 })).toBe(true);
  });
});

describe("the app's endpoints and webhooks (§11)", () => {
  test("an erasure may name one declaration", () => {
    const request = { request: "req_1", subject: "person:example/8841", deadline: at(1000) };
    expect(v.is(EraseRequestSchema, request)).toBe(true);
    expect(v.is(EraseRequestSchema, { ...request, declaration: "performance-tracking" })).toBe(
      true,
    );
    expect(v.is(EraseRequestSchema, { ...request, purpose: "example/newsletter" })).toBe(false);
  });

  test("webhooks", () => {
    expect(WEBHOOK_TYPES).toEqual([
      "sync.poke",
      "policy.in_force",
      "request.created",
      "deletion_task.done",
    ]);
    const envelope = { v: 0, id: "wh_1", sentAt: at(0) };
    expect(
      v.is(WebhookSchema, { ...envelope, type: "sync.poke", subjects: ["person:example/8841"] }),
    ).toBe(true);
    expect(
      v.is(WebhookSchema, {
        ...envelope,
        type: "policy.in_force",
        app: "example",
        number: 3,
        root: h("e"),
        effectiveAt: at(0),
        tier: "additive",
      }),
    ).toBe(true);
    expect(
      v.is(WebhookSchema, {
        ...envelope,
        type: "request.created",
        request: "req_1",
        kind: "erasure",
        subject: "person:example/8841",
        declaration: "performance-tracking",
        deadline: at(1000),
      }),
    ).toBe(true);
    expect(v.is(WebhookSchema, { ...envelope, type: "policy.published" })).toBe(false);
  });
});

describe("site settings (§11)", () => {
  const settings = {
    validity: "P6M",
    askAgainLead: "P30D",
    cspMode: "enforce",
    regionRules: ["europe", "california"],
    rightsSections: [
      { jurisdiction: ["US-CA"], locale: "en", markdown: "## California\n\n{{contact.name}}" },
      { jurisdiction: [], locale: null, markdown: "## Everywhere" },
    ],
    rightsVariables: { "contact.name": "Example Ltd" },
  };

  test("the middleware reads what the administrator set", () => {
    expect(v.is(SiteSettingsSchema, settings)).toBe(true);
    expect(v.is(SiteSettingsSchema, { ...settings, regionRules: null })).toBe(true);
    expect(v.is(SiteSettingsSchema, { ...settings, cspMode: "block" })).toBe(false);
    expect(v.is(SiteSettingsSchema, { ...settings, validity: "a year" })).toBe(false);
    // Both periods are needed, and the lead is shorter than the validity.
    const { askAgainLead: _lead, ...withoutLead } = settings;
    expect(v.is(SiteSettingsSchema, withoutLead)).toBe(false);
    expect(v.is(SiteSettingsSchema, { ...settings, askAgainLead: "P6M" })).toBe(false);
    expect(v.is(SiteSettingsSchema, { ...settings, askAgainLead: "P1Y" })).toBe(false);
    expect(v.is(SiteSettingsSchema, { ...settings, askAgainLead: "PT0S" })).toBe(true);
    expect(periodsProblem({ validity: "P1Y", askAgainLead: "P90D" })).toBeNull();
    expect(periodsProblem({ validity: "P90D", askAgainLead: "P90D" })).toMatch(/shorter/);
    expect(periodsProblem({ validity: "PT0S", askAgainLead: "PT0S" })).toMatch(/validity/);
    expect(DEFAULT_SITE_SETTINGS).toMatchObject({ validity: "P1Y", askAgainLead: "P90D" });
    expect(v.is(SiteSettingsSchema, DEFAULT_SITE_SETTINGS)).toBe(true);
    expect(buildPath(ROUTES.siteSettings, { app: "example" })).toBe("/v1/apps/example/settings");
  });

  test("the chosen regional rules keep the shipped order; null is all", () => {
    expect(chosenRegionRules(null)).toBe(REGION_RULES);
    const chosen = chosenRegionRules(["california", "europe", "nowhere"]);
    expect(chosen.map((rule) => rule.id)).toEqual(
      REGION_RULES.filter((rule) => ["california", "europe"].includes(rule.id)).map(
        (rule) => rule.id,
      ),
    );
    expect(chosenRegionRules([])).toEqual([]);
  });

  test("the first rights section that fits the place and the locale is the one shown", () => {
    const california = resolveJurisdiction({ country: "US", region: "CA" });
    const germany = resolveJurisdiction({ country: "DE" });
    const hook = rightsSectionOf(settings.rightsSections, () => "fallback");
    expect(hook(california, "en-US")).toContain("California");
    expect(hook(california, "de")).toBe("## Everywhere");
    expect(hook(germany, "en")).toBe("## Everywhere");
    expect(rightsSectionOf([], () => "fallback")(germany, "en")).toBe("fallback");
    expect(rightsSectionOf([])(germany, "en")).toBeNull();
  });

  test("rights sections are rendered with the deployment's current values", () => {
    expect(rightsVariablesOf(settings.rightsSections, { "contact.name": "A", other: "x" })).toEqual(
      {
        variables: { "contact.name": "A" },
        missing: [],
      },
    );
    expect(rightsVariablesOf(settings.rightsSections, {})).toEqual({
      variables: {},
      missing: ["contact.name"],
    });
    // What a version was approved with stays as approved.
    expect(
      renderVariables({ "contact.name": "Approved" }, { "contact.name": "A", dpo: "D" }),
    ).toEqual({ "contact.name": "Approved", dpo: "D" });
    expect(renderVariables(null, { dpo: "D" })).toEqual({ dpo: "D" });
  });
});
