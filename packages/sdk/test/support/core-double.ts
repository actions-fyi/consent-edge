/**
 * A small stand-in for core, for the SDK's tests: a fetch handler that follows the protocol in
 * `@consentedge/schema` (routes, bodies, tokens, digests, record rules) and keeps its events in
 * memory.
 *
 * It is not a fake of a binding. It plays the remote party, so that the tests can make core
 * unreachable, let it hold other events than the app, and sign requests as core does.
 */
import {
  asHash,
  buildPath,
  computeSyncState,
  deletionTaskId,
  DeletionTasksRequestSchema,
  EventsBatchRequestSchema,
  exportPublicJwk,
  generateEd25519KeyPair,
  hashPolicy,
  hasRequiredAuthority,
  isSupportedProtocol,
  JWKS_PATH,
  parsePrivacyMd,
  problem,
  PROBLEM_CONTENT_TYPE,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  recordRefusal,
  ROUTES,
  SIGNATURE_HEADER,
  signRequest,
  snapshotDeclarations,
  subjectDigest,
  timestampMs,
  toTimestamp,
  verifyAppToken,
  WaitingReportSchema,
  withEventId,
  type Ed25519PublicJwk,
  type EventInput,
  type EventRecord,
  type EventResult,
  type Hash,
  type Jwks,
  type PolicyVersion,
  type ProblemCode,
  type RequestStatusReport,
  type SiteSettings,
  type StoredDeletionTask,
  type StoredEvent,
  type SyncState,
  type WaitingReport,
} from "@consentedge/schema";
import * as v from "valibot";

/** Options of {@link CoreDouble.create}. */
export interface CoreDoubleOptions {
  /** The one app this core knows. */
  app: string;
  /** Core's origin, e.g. `https://core.test`. */
  origin: string;
  /** The app's key set, against which app tokens are verified. */
  appJwks: () => Promise<Jwks>;
  /** The shared test clock. */
  now: () => number;
}

const HEADERS = { [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: HEADERS });
}

function fail(code: ProblemCode): Response {
  const body = problem(code);
  return new Response(JSON.stringify(body), {
    status: body.status,
    headers: { ...HEADERS, "content-type": PROBLEM_CONTENT_TYPE },
  });
}

/** A hash made of one hex digit, for values the tests do not look into. */
export function h(digit: string): Hash {
  return asHash(`sha256:${digit.repeat(64)}`);
}

/** What {@link CoreDouble.consent} takes beside the party and its choices. */
export interface ConsentInput {
  /** When the party consented. Defaults to now. */
  at?: number;
  /** The place resolved for the visit, e.g. `DE`. */
  region?: string;
  /** Whether the Global Privacy Control signal was set. */
  gpc?: boolean;
  /** The person acting, for an organisation. Defaults to the subject for a person. */
  actor?: string;
  /** Required declarations with zones the consent page presented beside the offered ones. */
  presented?: readonly string[];
}

/** The stand-in for core. */
export class CoreDouble {
  /** When `false`, every request fails as a network error would. */
  reachable = true;
  /** Every request received, as `METHOD /path`. */
  readonly calls: string[] = [];
  /** Declarations for which submitted events are refused with `unknown_declaration`. */
  readonly unknownDeclarations = new Set<string>();
  /** When `true`, responses lack the protocol header. */
  omitProtocolHeader = false;
  /** The events core holds, by ID. */
  readonly events = new Map<string, StoredEvent>();
  /** The status reports received on `POST /v1/requests/{id}/status`, by core's request ID. */
  readonly statusReports = new Map<string, RequestStatusReport[]>();
  /** The policy version in force, with its text. */
  inForce: { version: PolicyVersion; content: string } | null = null;
  /** The site's settings; `null` answers 404. */
  settings: SiteSettings | null = null;
  /** The deletion tasks core holds, by ID. */
  readonly tasks = new Map<string, StoredDeletionTask>();
  /** The erasure requests core holds: request ID to subject. */
  readonly erasures = new Map<string, string>();
  /** The waiting reports received, oldest first. */
  readonly waiting: WaitingReport[] = [];

  /** Core's current public key. */
  jwk: Ed25519PublicJwk;
  private readonly options: CoreDoubleOptions;
  private keys: CryptoKeyPair;

  private constructor(options: CoreDoubleOptions, keys: CryptoKeyPair, jwk: Ed25519PublicJwk) {
    this.options = options;
    this.keys = keys;
    this.jwk = jwk;
  }

  /** Creates a core with a fresh signing key. */
  static async create(options: CoreDoubleOptions): Promise<CoreDouble> {
    const keys = await generateEd25519KeyPair();
    return new CoreDouble(options, keys, await exportPublicJwk(keys.publicKey));
  }

  /** Replaces core's signing key, as a rotation would. */
  async rotateKey(): Promise<void> {
    this.keys = await generateEd25519KeyPair();
    this.jwk = await exportPublicJwk(this.keys.publicKey);
  }

  /**
   * Brings a `PRIVACY.md` into force, as an approval would: the next version number, its
   * snapshots and its root. `change` edits the parsed declarations first, for a version that
   * differs from the app's build.
   */
  async approve(
    content: string,
    change?: (declarations: PolicyVersion["declarations"]) => PolicyVersion["declarations"],
  ): Promise<PolicyVersion> {
    const parsed = parsePrivacyMd(content);
    if (!parsed.ok) throw new Error("The policy does not parse");
    const now = toTimestamp(this.options.now());
    const snapshots = await snapshotDeclarations(parsed.policy);
    const version: PolicyVersion = {
      v: 0,
      app: this.options.app,
      number: (this.inForce?.version.number ?? 0) + 1,
      source: "served",
      locale: parsed.policy.locale,
      root: await hashPolicy(parsed.policy),
      categories: parsed.policy.categories,
      declarations: change ? change(snapshots) : snapshots,
      ownSection: 1,
      variables: { "contact.name": "The privacy team" },
      state: "in_force",
      tier: "additive",
      comparedWith: this.inForce?.version.number ?? null,
      createdAt: now,
      approvedAt: now,
      effectiveAt: now,
    };
    this.inForce = { version, content };
    return version;
  }

  /** Stores an event at core directly, as the middleware's intake would. Returns it with its ID. */
  async record(event: EventInput): Promise<StoredEvent> {
    const parsed = v.parse(EventsBatchRequestSchema, { events: [event] });
    const stored = await withEventId(parsed.events[0] as EventRecord);
    this.events.set(stored.id, stored);
    return stored;
  }

  /**
   * Records a consent as the middleware would have sent it: for the version in force, offering
   * every optional declaration the subject's kind can consent to, granting `granted`.
   */
  async consent(
    subject: string,
    granted: readonly string[],
    input: ConsentInput = {},
  ): Promise<StoredEvent> {
    if (!this.inForce) throw new Error("No policy version is in force");
    const { version } = this.inForce;
    const organisation = subject.startsWith("org:");
    const device = subject.startsWith("device:");
    const offered = Object.fromEntries(
      version.declarations
        .filter((entry) => entry.optional)
        .filter((entry) => (entry.owner === "organisation") === organisation)
        .map((entry) => [entry.id, { revision: entry.revision, block: entry.block }]),
    );
    const actor = input.actor ?? (device ? undefined : subject);
    return this.record({
      v: 0,
      type: "consent",
      app: this.options.app,
      subject,
      ...(actor === undefined ? {} : { actor, authority: ["consent.manage"] }),
      occurredAt: toTimestamp(input.at ?? this.options.now()),
      origin: "gate",
      context: {
        ...(input.region === undefined ? {} : { region: input.region }),
        gpc: input.gpc ?? false,
      },
      version: version.number,
      policy: version.root,
      offered,
      presented: [...Object.keys(offered), ...(input.presented ?? [])].toSorted(),
      granted: granted.toSorted(),
      proof: h("a"),
    });
  }

  /**
   * Marks a deletion task done, as the privacy contact would in the admin dashboard. Returns the
   * body of the `deletion_task.done` webhook core then sends.
   */
  markDone(id: string): Record<string, unknown> {
    const stored = this.tasks.get(id);
    if (!stored) throw new Error("Core holds no such task");
    const doneAt = toTimestamp(this.options.now());
    this.tasks.set(id, { ...stored, status: "done", doneAt });
    const { subject, declaration, target, ref } = stored.task;
    return {
      v: 0,
      id: `wh_${id.slice(-12)}`,
      sentAt: doneAt,
      type: "deletion_task.done",
      task: id,
      subject,
      declaration,
      target,
      ref,
      doneAt,
    };
  }

  /** Records a withdrawal at core, as the privacy portal would. */
  withdrawal(subject: string, declarations: readonly string[], at?: number): Promise<StoredEvent> {
    return this.record({
      v: 0,
      type: "withdrawn",
      app: this.options.app,
      subject,
      ...(subject.startsWith("device:") ? {} : { actor: subject, authority: ["consent.manage"] }),
      occurredAt: toTimestamp(at ?? this.options.now()),
      origin: "core",
      declarations: declarations.toSorted(),
    });
  }

  /** The events core holds for a subject. */
  eventsOf(subject: string): StoredEvent[] {
    return [...this.events.values()].filter((event) => event.subject === subject);
  }

  /** Core's digest tree. */
  syncState(): Promise<SyncState> {
    const bySubject = new Map<string, Hash[]>();
    for (const event of this.events.values()) {
      bySubject.set(event.subject, [...(bySubject.get(event.subject) ?? []), event.id]);
    }
    return computeSyncState(bySubject);
  }

  /**
   * A request to the app, signed as core signs (protocol §10). `overrides` lets a test sign with
   * another key, for another audience, or change the body after signing.
   */
  async signedRequest(
    method: "GET" | "POST",
    url: string,
    body?: unknown,
    overrides: {
      privateKey?: CryptoKey;
      audience?: string;
      issuer?: string;
      sentBody?: string;
      jti?: string;
      omitSignature?: boolean;
      omitProtocol?: boolean;
    } = {},
  ): Promise<Request> {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const signature = await signRequest(
      { method, url, body: text },
      {
        privateKey: overrides.privateKey ?? this.keys.privateKey,
        kid: this.jwk.kid,
        issuer: overrides.issuer ?? this.options.origin,
        audience: overrides.audience ?? this.options.app,
        now: this.options.now(),
        ...(overrides.jti === undefined ? {} : { jti: overrides.jti }),
      },
    );
    const headers = new Headers();
    if (!overrides.omitProtocol) headers.set(PROTOCOL_HEADER, String(PROTOCOL_VERSION));
    if (!overrides.omitSignature) headers.set(SIGNATURE_HEADER, signature);
    const sent = overrides.sentBody ?? text;
    if (sent !== undefined) headers.set("content-type", "application/json");
    return new Request(url, { method, headers, ...(sent === undefined ? {} : { body: sent }) });
  }

  /** The `fetch` to hand to the SDK. */
  readonly fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const response = await this.answer(input, init);
    if (!this.omitProtocolHeader) return response;
    const headers = new Headers(response.headers);
    headers.delete(PROTOCOL_HEADER);
    return new Response(response.body, { status: response.status, headers });
  };

  private async answer(input: string, init: RequestInit): Promise<Response> {
    if (!this.reachable) throw new TypeError("Network connection lost");
    const url = new URL(input);
    const method = init.method ?? "GET";
    const path = url.pathname;
    this.calls.push(`${method} ${path}`);
    const headers = new Headers(init.headers);

    if (method === "GET" && path === JWKS_PATH) return json({ keys: [this.jwk] });
    if (!isSupportedProtocol(headers.get(PROTOCOL_HEADER))) {
      return fail("unsupported_protocol_version");
    }
    try {
      const token = headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
      const claims = await verifyAppToken(token, this.options.appJwks, {
        audience: this.options.origin,
        now: this.options.now(),
      });
      if (claims.iss !== this.options.app) return fail("forbidden");
    } catch {
      return fail("unauthorized");
    }

    if (method === "POST" && path === ROUTES.events.path) {
      return this.submit(JSON.parse(String(init.body)));
    }
    if (method === "GET" && path === ROUTES.syncRoot.path) {
      const { root, buckets } = await this.syncState();
      return json({ root, buckets });
    }
    const bucket = /^\/v1\/sync\/buckets\/(\d+)$/.exec(path);
    if (method === "GET" && bucket) {
      const n = Number(bucket[1]);
      const state = await this.syncState();
      return json({ bucket: n, digest: state.buckets[n], subjects: state.subjects[n] });
    }
    const subject = /^\/v1\/subjects\/([^/]+)\/events$/.exec(path);
    if (method === "GET" && subject) {
      const id = decodeURIComponent(subject[1] ?? "");
      const events = this.eventsOf(id).toSorted((a, b) =>
        a.occurredAt + a.id < b.occurredAt + b.id ? -1 : 1,
      );
      if (events.length === 0) return fail("not_found");
      return json({
        subject: id,
        digest: await subjectDigest(events.map((event) => event.id)),
        events,
      });
    }
    if (method === "GET" && path === buildPath(ROUTES.policyInForce, { app: this.options.app })) {
      if (!this.inForce) return fail("not_found");
      return json({ ...this.inForce, pending: null });
    }
    const status = /^\/v1\/requests\/([^/]+)\/status$/.exec(path);
    if (method === "POST" && status) {
      const id = decodeURIComponent(status[1] ?? "");
      const report = JSON.parse(String(init.body)) as RequestStatusReport;
      this.statusReports.set(id, [...(this.statusReports.get(id) ?? []), report]);
      const open = [...this.tasks.values()].filter(
        (stored) => stored.task.request === id && stored.status === "open",
      ).length;
      return json({
        id,
        kind: report.kind,
        status: report.status === "completed" && open > 0 ? "in_progress" : report.status,
        deadline: toTimestamp(this.options.now()),
        completedAt: open > 0 ? null : (report.completedAt ?? null),
        openTasks: open,
      });
    }
    const app = { app: this.options.app };
    if (method === "GET" && path === buildPath(ROUTES.siteSettings, app)) {
      return this.settings ? json(this.settings) : fail("not_found");
    }
    if (method === "POST" && path === buildPath(ROUTES.deletionTasks, app)) {
      return this.takeTasks(JSON.parse(String(init.body)));
    }
    if (method === "GET" && path === buildPath(ROUTES.deletionTaskList, app)) {
      const wanted = url.searchParams;
      const tasks = [...this.tasks.values()]
        .filter((stored) => !wanted.has("status") || stored.status === wanted.get("status"))
        .filter((stored) => !wanted.has("subject") || stored.task.subject === wanted.get("subject"))
        .filter((stored) => !wanted.has("request") || stored.task.request === wanted.get("request"))
        .toSorted((a, b) => (a.task.createdAt + a.id < b.task.createdAt + b.id ? -1 : 1));
      return json({ tasks, next: null });
    }
    if (method === "POST" && path === buildPath(ROUTES.waiting, app)) {
      const report = v.parse(WaitingReportSchema, JSON.parse(String(init.body)));
      this.waiting.push(report);
      return json({ source: "app", ...report });
    }
    return fail("not_found");
  }

  /** The reason core refuses an event an app submits, by the rules of protocol §7 and §11. */
  private refusal(event: EventRecord): string | null {
    if (event.app !== this.options.app) return "foreign_app";
    if (event.type === "consent") return "proof_required";
    if (event.origin !== "app") return "origin_not_allowed";
    if (!hasRequiredAuthority(event)) return "missing_authority";
    if (timestampMs(event.occurredAt) > this.options.now() + 1000) return "in_the_future";
    if (
      event.type === "withdrawn" &&
      event.declarations.some((id) => this.unknownDeclarations.has(id))
    ) {
      return "unknown_declaration";
    }
    return recordRefusal(event, this.inForce?.version.declarations);
  }

  private async takeTasks(body: unknown): Promise<Response> {
    const parsed = v.safeParse(DeletionTasksRequestSchema, body);
    if (!parsed.success) return fail("invalid_request");
    const results: unknown[] = [];
    for (const task of parsed.output.tasks) {
      const id = await deletionTaskId(task);
      if (task.app !== this.options.app) {
        results.push({ id, status: "rejected", reason: "foreign_app" });
      } else if (task.request !== undefined && this.erasures.get(task.request) !== task.subject) {
        results.push({ id, status: "rejected", reason: "unknown_request" });
      } else if (this.tasks.has(id)) {
        results.push({ id, status: "duplicate" });
      } else {
        this.tasks.set(id, { id, task, status: "open", doneAt: null });
        results.push({ id, status: "stored" });
      }
    }
    return json({ results });
  }

  private async submit(body: unknown): Promise<Response> {
    const parsed = v.safeParse(EventsBatchRequestSchema, body);
    if (!parsed.success) return fail("invalid_event");
    const results: EventResult[] = [];
    for (const event of parsed.output.events) {
      const stored = await withEventId(event);
      const reason = this.refusal(event);
      if (reason !== null) {
        results.push({ id: stored.id, status: "rejected", reason } as EventResult);
      } else if (this.events.has(stored.id)) {
        results.push({ id: stored.id, status: "duplicate" });
      } else {
        this.events.set(stored.id, stored);
        results.push({ id: stored.id, status: "stored" });
      }
    }
    return json({ results });
  }
}
