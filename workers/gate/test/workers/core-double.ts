/**
 * A small double of core for the middleware's tests: a real Worker that speaks the protocol with
 * the schema package (protocol §11). It verifies what core verifies (gate tokens, receipts,
 * proofs), keeps records in memory, and lets a test set it up and look at what it received
 * through `/__control` and `/__state`. It is not core: it has no store and no dashboards.
 */
import {
  AuthError,
  computeConsentState,
  CONSENTEDGE_SECTION_VERSION,
  ConsentRequestSchema,
  CspReportsRequestSchema,
  DEFAULT_SITE_SETTINGS,
  DriftRequestSchema,
  EventsBatchRequestSchema,
  fetchJwks,
  FindingsRequestSchema,
  GATE_WELL_KNOWN,
  grantExpiry,
  hashPolicy,
  isSupportedProtocol,
  JwksSchema,
  mergeConsent,
  mergeRecord,
  MergeRequestSchema,
  parsePrivacyMd,
  PolicyObservedRequestSchema,
  problem,
  PROBLEM_CONTENT_TYPE,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  recordRefusal,
  SiteSettingsSchema,
  snapshotDeclarations,
  toTimestamp,
  verifyConsentProof,
  verifyConsentReceipt,
  verifyGateToken,
  WaitingReportSchema,
  withEventId,
  type ConsentRequest,
  type ConsentState,
  type CspViolation,
  type DriftReport,
  type EventRecord,
  type Finding,
  type Jwks,
  type PolicyVersion,
  type ProblemCode,
  type SiteSettings,
  type StoredEvent,
  type WaitingReportResponse,
} from "@consentedge/schema";
import * as v from "valibot";

interface DoubleEnv {
  /** The origin core answers on: the audience of gate tokens. */
  CORE_ORIGIN: string;
  /** The middleware's public keys, as a JWKS; or empty, to read them from the site. */
  GATE_JWKS?: string;
  /** The site's origin, to read the middleware's keys from its well-known path. */
  SITE_ORIGIN?: string;
}

interface Stored {
  version: PolicyVersion;
  content: string;
}

interface State {
  policy: Stored | null;
  pending: number | null;
  events: StoredEvent[];
  proofs: Record<string, ConsentRequest>;
  observed: { content: string; observedAt: string }[];
  findings: Finding[];
  drift: DriftReport[];
  csp: { reports: CspViolation[]; receivedAt: string }[];
  merges: unknown[];
  /** Every request under `/v1/`: method, path and how it was answered. */
  requests: { method: string; path: string; status: number }[];
  /** Answer this many requests under `/v1/` with status 503 first. */
  fail: number;
  /** The site settings the double answers, and computes states with: both periods. */
  settings: SiteSettings;
  /** The latest report of the middleware about records that wait (protocol §11). */
  waiting: WaitingReportResponse | null;
  /** Every such report, in the order they arrived. */
  waitingReports: WaitingReportResponse[];
  /** Answer this many `POST` requests whose path ends with `path` with `status`: a final refusal. */
  refuse: { path: string; status: number; times: number } | null;
  /** The key set the double publishes as core's, for requests it signs. */
  jwks: unknown;
}

function fresh(): State {
  return {
    policy: null,
    pending: null,
    events: [],
    proofs: {},
    observed: [],
    findings: [],
    drift: [],
    csp: [],
    merges: [],
    requests: [],
    fail: 0,
    settings: {
      ...DEFAULT_SITE_SETTINGS,
      rightsSections: [],
      rightsVariables: {},
    },
    waiting: null,
    waitingReports: [],
    refuse: null,
    jwks: { keys: [] },
  };
}

let state = fresh();

function refuse(code: ProblemCode, extensions?: Record<string, unknown>): Response {
  const body = problem(code, extensions ? { extensions } : {});
  return new Response(JSON.stringify(body), {
    status: body.status,
    headers: { "content-type": PROBLEM_CONTENT_TYPE, [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) },
  });
}

function answer(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) },
  });
}

async function gateKeys(env: DoubleEnv): Promise<Jwks> {
  if (env.GATE_JWKS) return v.parse(JwksSchema, JSON.parse(env.GATE_JWKS));
  return fetchJwks(`${env.SITE_ORIGIN ?? ""}${GATE_WELL_KNOWN.jwks}`, (url, init) =>
    fetch(url, init),
  );
}

async function versionOf(
  app: string,
  content: string,
  number: number,
  variables: Record<string, string>,
): Promise<Stored> {
  const parsed = parsePrivacyMd(content);
  if (!parsed.ok) throw new Error("The test policy does not parse");
  const now = toTimestamp(Date.now());
  return {
    content,
    version: {
      v: PROTOCOL_VERSION,
      app,
      number,
      source: "served",
      locale: parsed.policy.locale,
      root: await hashPolicy(parsed.policy),
      categories: parsed.policy.categories,
      declarations: await snapshotDeclarations(parsed.policy),
      ownSection: CONSENTEDGE_SECTION_VERSION,
      variables,
      state: "in_force",
      tier: "additive",
      comparedWith: null,
      createdAt: now,
      approvedAt: now,
      effectiveAt: now,
    },
  };
}

async function stateOf(subject: string): Promise<ConsentState> {
  return computeConsentState({
    subject,
    events: state.events,
    version: state.policy?.version ?? null,
    expiry: grantExpiry(state.settings, Date.now()),
  });
}

async function store(event: EventRecord): Promise<{ stored: StoredEvent; duplicate: boolean }> {
  const stored = await withEventId(event);
  const duplicate = state.events.some((held) => held.id === stored.id);
  if (!duplicate) state.events.push(stored);
  return { stored, duplicate };
}

async function takeConsent(
  env: DoubleEnv,
  request: ConsentRequest,
): Promise<Response | StoredEvent> {
  const { event, proof, receipt } = request;
  try {
    await verifyConsentReceipt(receipt, event, await gateKeys(env));
  } catch (error) {
    return refuse("invalid_proof", { code: error instanceof AuthError ? error.code : "receipt" });
  }
  if (event.type !== "consent") return refuse("invalid_event");
  const verified = await verifyConsentProof(event, proof);
  if (!verified.ok) return refuse("invalid_proof", { failures: verified.failures });
  if (!state.policy || state.policy.version.number !== event.version) {
    return refuse("invalid_event", { code: "unknown_declaration" });
  }
  const refusal = recordRefusal(event, state.policy.version.declarations);
  if (refusal) return refuse("forbidden", { code: refusal });
  const { stored } = await store(event);
  state.proofs[stored.id] = request;
  return stored;
}

async function control(request: Request): Promise<Response> {
  const body = (await request.json()) as {
    reset?: boolean;
    app?: string;
    policy?: { content: string; variables?: Record<string, string>; number?: number } | null;
    fail?: number;
    events?: EventRecord[];
    settings?: Partial<SiteSettings>;
    refuse?: State["refuse"];
    jwks?: unknown;
  };
  if (body.reset) state = fresh();
  if (body.refuse !== undefined) state.refuse = body.refuse;
  if (body.jwks !== undefined) state.jwks = body.jwks;
  // Core refuses settings that do not fit together, such as a lead as long as the validity.
  if (body.settings) {
    state.settings = v.parse(SiteSettingsSchema, { ...state.settings, ...body.settings });
  }
  if (body.policy === null) state.policy = null;
  else if (body.policy) {
    state.policy = await versionOf(
      body.app ?? "example",
      body.policy.content,
      body.policy.number ?? (state.policy?.version.number ?? 0) + 1,
      body.policy.variables ?? {},
    );
  }
  if (body.fail !== undefined) state.fail = body.fail;
  const stored: StoredEvent[] = [];
  for (const event of body.events ?? []) stored.push((await store(event)).stored);
  return answer({ events: stored, version: state.policy?.version ?? null });
}

async function api(request: Request, env: DoubleEnv, url: URL): Promise<Response> {
  if (!isSupportedProtocol(request.headers.get(PROTOCOL_HEADER))) {
    return refuse("unsupported_protocol_version");
  }
  if (state.fail > 0) {
    state.fail -= 1;
    return new Response("unavailable", { status: 503 });
  }
  const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  let app: string;
  try {
    app = (await verifyGateToken(token ?? "", await gateKeys(env), { audience: env.CORE_ORIGIN }))
      .iss;
  } catch (error) {
    return refuse("unauthorized", { code: error instanceof AuthError ? error.code : "token" });
  }
  const path = url.pathname;
  const scoped = /^\/v1\/apps\/([^/]+)\/(.+)$/.exec(path);
  if (scoped && decodeURIComponent(scoped[1] ?? "") !== app) return refuse("forbidden");
  const rest = scoped?.[2] ?? "";
  const body: unknown = request.method === "POST" ? await request.json() : undefined;
  if (
    request.method === "POST" &&
    state.refuse &&
    state.refuse.times > 0 &&
    path.endsWith(state.refuse.path)
  ) {
    state.refuse.times -= 1;
    return new Response("refused", { status: state.refuse.status });
  }

  if (request.method === "POST" && path === "/v1/events") {
    const parsed = v.safeParse(EventsBatchRequestSchema, body);
    if (!parsed.success) return refuse("invalid_event");
    const results = [];
    for (const event of parsed.output.events) {
      const stored = await withEventId(event);
      if (event.app !== app)
        results.push({ id: stored.id, status: "rejected", reason: "foreign_app" });
      else if (event.type === "consent") {
        results.push({ id: stored.id, status: "rejected", reason: "proof_required" });
      } else {
        const { duplicate } = await store(event);
        results.push({ id: stored.id, status: duplicate ? "duplicate" : "stored" });
      }
    }
    return answer({ results });
  }
  if (request.method === "GET" && rest === "settings") return answer(state.settings);
  if (request.method === "GET" && rest === "policy") {
    if (!state.policy) return refuse("not_found");
    return answer({ ...state.policy, pending: state.pending });
  }
  if (request.method === "POST" && rest === "policy/observed") {
    const parsed = v.safeParse(PolicyObservedRequestSchema, body);
    if (!parsed.success) return refuse("invalid_request");
    state.observed.push(parsed.output);
    const policy = parsePrivacyMd(parsed.output.content);
    if (!policy.ok) return answer({ status: "invalid", issues: policy.issues });
    const root = await hashPolicy(policy.policy);
    if (state.policy && state.policy.version.root === root) {
      return answer({ status: "known", version: state.policy.version });
    }
    // A new content is a new version that waits for approval. The one in force stays.
    const number = Math.max(state.policy?.version.number ?? 0, state.pending ?? 0) + 1;
    state.pending = number;
    const created = await versionOf(app, parsed.output.content, number, {});
    return answer({
      status: "created",
      version: {
        ...created.version,
        state: "pending",
        variables: null,
        approvedAt: null,
        effectiveAt: null,
      },
    });
  }
  if (request.method === "POST" && rest === "consents") {
    const parsed = v.safeParse(ConsentRequestSchema, body);
    if (!parsed.success) return refuse("invalid_request");
    const taken = await takeConsent(env, parsed.output);
    if (taken instanceof Response) return taken;
    return answer({ id: taken.id, status: "stored", state: await stateOf(taken.subject) });
  }
  const subject = /^subjects\/([^/]+)\/consent$/.exec(rest)?.[1];
  if (request.method === "GET" && subject !== undefined) {
    return answer(await stateOf(decodeURIComponent(subject)));
  }
  if (request.method === "POST" && rest === "merges") {
    const parsed = v.safeParse(MergeRequestSchema, body);
    if (!parsed.success) return refuse("invalid_request");
    state.merges.push(parsed.output);
    const { anonymous, account, occurredAt } = parsed.output;
    const result = mergeConsent(
      state.events.filter((event) => event.subject === anonymous),
      state.events.filter((event) => event.subject === account),
      state.policy?.version ?? { declarations: [] },
      { expiry: grantExpiry(state.settings, Date.now()) },
    );
    if (result.status === "conflict" && !parsed.output.answer) {
      return answer({
        status: "conflict",
        conflicts: result.conflicts,
        carry: result.carry.map((grant) => grant.declaration),
      });
    }
    const events: StoredEvent[] = [];
    if (parsed.output.answer) {
      // Both are recorded, or neither: the answer is checked before the merge is stored.
      const taken = await takeConsent(env, parsed.output.answer);
      if (taken instanceof Response) return taken;
      events.push(taken);
    }
    const merged = await store(
      mergeRecord({ account, anonymous, result, occurredAt, origin: "core" }) as EventRecord,
    );
    events.unshift(merged.stored);
    return answer({ status: "merged", events, state: await stateOf(account) });
  }
  if (request.method === "POST" && rest === "waiting") {
    const parsed = v.safeParse(WaitingReportSchema, body);
    if (!parsed.success) return refuse("invalid_request");
    const report: WaitingReportResponse = { source: "gate", ...parsed.output };
    state.waitingReports.push(report);
    // A report counted before the one held changes nothing.
    if (!state.waiting || state.waiting.reportedAt <= report.reportedAt) state.waiting = report;
    return answer(state.waiting);
  }
  if (request.method === "POST" && rest === "findings") {
    const parsed = v.safeParse(FindingsRequestSchema, body);
    if (!parsed.success) return refuse("invalid_request");
    state.findings.push(...parsed.output.findings);
    return answer({ accepted: parsed.output.findings.length });
  }
  if (request.method === "POST" && rest === "drift") {
    const parsed = v.safeParse(DriftRequestSchema, body);
    if (!parsed.success) return refuse("invalid_request");
    state.drift.push(...parsed.output.reports);
    return answer({ accepted: parsed.output.reports.length });
  }
  if (request.method === "POST" && rest === "csp-reports") {
    const parsed = v.safeParse(CspReportsRequestSchema, body);
    if (!parsed.success) return refuse("invalid_request");
    state.csp.push(parsed.output);
    return answer({ accepted: parsed.output.reports.length });
  }
  return refuse("not_found");
}

export default {
  async fetch(request: Request, env: DoubleEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/__control") return control(request);
    if (url.pathname === "/__state") return answer(state);
    if (url.pathname === "/.well-known/jwks.json") return answer(state.jwks);
    if (!url.pathname.startsWith("/v1/")) return refuse("not_found");
    const response = await api(request, env, url);
    state.requests.push({ method: request.method, path: url.pathname, status: response.status });
    return response;
  },
};
