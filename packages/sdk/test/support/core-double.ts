/**
 * A small stand-in for core, for the SDK's tests: a fetch handler that follows the protocol in
 * `@consentedge/schema` (routes, bodies, tokens, digests) and keeps its events in memory.
 *
 * It is not a fake of a binding. It plays the remote party, so that the tests can make core
 * unreachable, let it hold other events than the app, and sign requests as core does.
 */
import {
  buildPath,
  computeSyncState,
  EventsBatchRequestSchema,
  exportPublicJwk,
  generateEd25519KeyPair,
  hashManifest,
  JWKS_PATH,
  problem,
  PROBLEM_CONTENT_TYPE,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  ROUTES,
  SIGNATURE_HEADER,
  signRequest,
  subjectDigest,
  toTimestamp,
  verifyAppToken,
  withEventId,
  isSupportedProtocol,
  type Ed25519PublicJwk,
  type EventInput,
  type EventRecord,
  type EventResult,
  type Hash,
  type Jwks,
  type Manifest,
  type ProblemCode,
  type PublishedPolicyVersion,
  type RequestStatusReport,
  type StoredEvent,
  type SyncState,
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

/** The stand-in for core. */
export class CoreDouble {
  /** When `false`, every request fails as a network error would. */
  reachable = true;
  /** Every request received, as `METHOD /path`. */
  readonly calls: string[] = [];
  /** Purposes for which submitted events are refused with `unknown_purpose`. */
  readonly refusedPurposes = new Set<string>();
  /** Purposes for which submitted events are refused for good, with `wrong_instrument`. */
  readonly forbiddenPurposes = new Set<string>();
  /** Published purposes the deployment has not enabled. */
  readonly disabledPurposes = new Set<string>();
  /** The deployment's skew window, in seconds. */
  skewWindowSeconds = 300;
  /** When `true`, responses lack the protocol header. */
  omitProtocolHeader = false;
  /** The events core holds, by ID. */
  readonly events = new Map<string, StoredEvent>();
  /** The policy versions in force, as `GET …/policy-versions` lists them. */
  readonly policyVersions: PublishedPolicyVersion[] = [];
  /** The status reports received on `POST /v1/requests/{id}/status`, by core's request ID. */
  readonly statusReports = new Map<string, RequestStatusReport[]>();
  /** Requests core does not know: a report on them is answered 404. */
  readonly unknownRequests = new Set<string>();
  /** The published manifest, if any. */
  published: { manifest: Manifest; hash: Hash; publishedAt: string } | null = null;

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

  /** Publishes a manifest: `GET …/manifests/current` returns it from now on. */
  async publish(manifest: Manifest): Promise<Hash> {
    const hash = await hashManifest(manifest);
    this.published = { manifest, hash, publishedAt: toTimestamp(this.options.now()) };
    return hash;
  }

  /** Stores an event at core directly, as the user dashboard would. Returns it with its ID. */
  async record(event: EventInput): Promise<StoredEvent> {
    const parsed = v.parse(EventsBatchRequestSchema, { events: [event] });
    const stored = await withEventId(parsed.events[0] as EventRecord);
    this.events.set(stored.id, stored);
    return stored;
  }

  /** The IDs of the events core holds for a subject. */
  eventIds(subject: string): Hash[] {
    return [...this.events.values()]
      .filter((event) => event.subject === subject)
      .map((event) => event.id);
  }

  /** Core's digest tree. */
  syncState(): Promise<SyncState> {
    const bySubject = new Map<string, Hash[]>();
    for (const event of this.events.values()) {
      bySubject.set(event.subject, [...(bySubject.get(event.subject) ?? []), event.id]);
    }
    return computeSyncState(bySubject);
  }

  /** Number of requests received so far. */
  get callCount(): number {
    return this.calls.length;
  }

  /**
   * A request to the app, signed as core signs (protocol §9). `overrides` lets a test sign with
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
      const events = [...this.events.values()]
        .filter((event) => event.subject === id)
        .toSorted((a, b) => (a.occurredAt + a.id < b.occurredAt + b.id ? -1 : 1));
      if (events.length === 0) return fail("not_found");
      return json({
        subject: id,
        digest: await subjectDigest(events.map((event) => event.id)),
        events,
      });
    }
    if (method === "GET" && path === buildPath(ROUTES.manifestCurrent, { app: this.options.app })) {
      if (!this.published) return fail("not_found");
      return json({
        ...this.published,
        deployment: {
          enabledPurposes: this.published.manifest.purposes
            .map((purpose) => purpose.id)
            .filter((id) => !this.disabledPurposes.has(id)),
          skewWindowSeconds: this.skewWindowSeconds,
        },
        revisions: Object.fromEntries(
          this.published.manifest.purposes.map((purpose) => [purpose.id, purpose.revision]),
        ),
      });
    }
    if (method === "GET" && path === buildPath(ROUTES.policyVersions, { app: this.options.app })) {
      return json({ policyVersions: this.policyVersions });
    }
    const status = /^\/v1\/requests\/([^/]+)\/status$/.exec(path);
    if (method === "POST" && status) {
      const id = decodeURIComponent(status[1] ?? "");
      if (this.unknownRequests.has(id)) return fail("not_found");
      const report = JSON.parse(String(init.body)) as RequestStatusReport;
      this.statusReports.set(id, [...(this.statusReports.get(id) ?? []), report]);
      return json({
        id,
        kind: report.kind,
        status: report.status,
        deadline: toTimestamp(this.options.now()),
        completedAt: report.completedAt ?? null,
      });
    }
    return fail("not_found");
  }

  private async submit(body: unknown): Promise<Response> {
    const parsed = v.safeParse(EventsBatchRequestSchema, body);
    if (!parsed.success) return fail("invalid_event");
    const results: EventResult[] = [];
    for (const event of parsed.output.events) {
      const stored = await withEventId(event);
      const purpose = (event as { purpose?: string }).purpose;
      if (purpose !== undefined && this.refusedPurposes.has(purpose)) {
        results.push({ id: stored.id, status: "rejected", reason: "unknown_purpose" });
      } else if (purpose !== undefined && this.forbiddenPurposes.has(purpose)) {
        results.push({ id: stored.id, status: "rejected", reason: "wrong_instrument" });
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
