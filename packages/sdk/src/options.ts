/**
 * Options of `withConsentedge` and the shapes an app hands to the SDK.
 */
import type {
  AuthorityScope,
  HoldingsDocument,
  Jwks,
  StoredEvent,
  SubjectId,
  Timestamp,
} from "@consentedge/schema";
import type { Build, Features } from "./register.ts";
import type { Store } from "./stores/store.ts";

/** Who is signed in, as the app's own session says. */
export interface SessionIdentity {
  /** The app's opaque ID of the signed-in person. Not an email address. */
  user: string;
  /**
   * The app's opaque ID of the organisation the person acts for. With it, the party of the
   * request is the organisation and the person is checked against the organisation's consent.
   */
  organisation?: string;
  /**
   * What the person may do for the party. Defaults to both scopes for a person acting for
   * themself, and to none for a member of an organisation: only an authorised representative
   * (`consent.manage`) consents or withdraws for an organisation.
   */
  authority?: readonly AuthorityScope[];
}

/** What an export produced, handed to `deliverExport`. */
export interface ExportBundle {
  /** Core's request ID. */
  request: string;
  subject: SubjectId;
  generatedAt: Timestamp;
  /** The subject's consent records as the app holds them. */
  records: StoredEvent[];
  /** What each store holds about the subject, by store ID. */
  stores: Record<string, unknown>;
  /**
   * Where the subject's labelled data went (protocol §7, "Holdings and deletion"): the stores
   * it was written to and the hosts it was sent to, each with a reference. Never a value.
   */
  holdings: HoldingsDocument;
}

/** Where a delivered export can be downloaded. */
export interface ExportDownload {
  url: string;
  expiresAt: Timestamp;
}

/** What went wrong in background work, for the app's own error reporting. */
export interface BackgroundError {
  /** Which part of the SDK failed. */
  area: "sync" | "deletion" | "request" | "retention" | "webhook" | "consent_header";
  error: unknown;
}

/** A `fetch` with the plain signature the SDK needs. A service binding's `fetch` fits. */
export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

/** Options of `withConsentedge`. */
export interface Options {
  /** The `build` export of the module the CLI emits (`consentedge.build.ts`). */
  build: Build;
  /** The app's own D1 database. The SDK keeps its tables there (see `tablePrefix`). */
  db: D1Database;
  /** Core's base URL, e.g. `https://consent.example`. */
  coreUrl: string;
  /** The app's Ed25519 private key as a JWK, or the JWK as a JSON string (a Worker secret). */
  signingKey: { kty: string; crv?: string; x?: string; d?: string; kid?: string } | string;
  /**
   * The origin of the site the middleware stands on, e.g. `https://www.example`: the issuer of
   * the consent header and the place the middleware publishes its keys.
   */
  siteOrigin: string;
  /**
   * The app's own session: who is signed in on this request, or `null`. Called once per request.
   * It reads the app's session cookie; the SDK never looks at it.
   */
  session: (request: Request) => SessionIdentity | null | Promise<SessionIdentity | null>;
  /**
   * The declaration the app keeps a party's identity under: the session and the opaque IDs it
   * leads to, usually a required declaration such as `account`. The session callback reads
   * what it needs for that declaration, and a request that uses the party's IDs
   * (`currentParty()`) processes it. The analyzer labels both with it, so the IDs are not data
   * without a declaration. Without it, what the session callback reads is unlabelled.
   */
  identity?: string;
  /**
   * The organisation a person is a member of, or `null`. Used by the consent query for an opaque
   * user ID: a declaration about an organisation's data is checked against that organisation.
   */
  organisationOf?: (user: string) => string | null | Promise<string | null>;
  /** The app's features: each names the declarations it needs. */
  features?: Features;
  /** Every store the app reads or writes labelled data in. Deletion and retention go by them. */
  stores?: readonly Store[];
  /**
   * The path under which the endpoints for core are served: the path part of the base URL the
   * app registers at core. Defaults to `/consentedge`.
   */
  basePath?: string;
  /**
   * The middleware's public keys. Without them the SDK reads them from the site
   * (`/.well-known/consentedge/gate-jwks.json`) with `gateFetch` and caches them.
   */
  gateKeys?: Jwks | string;
  /** `fetch` used to read the middleware's keys. Defaults to the global one. */
  gateFetch?: Fetcher;
  /** `fetch` used for core. Defaults to the global one; pass a service binding's to use it. */
  fetch?: Fetcher;
  /** `fetch` used for outbound requests of declaration code. Defaults to the global one. */
  outboundFetch?: typeof fetch;
  /** Clock, in epoch milliseconds. Defaults to `Date.now`. */
  now?: () => number;
  /** Prefix of the SDK's tables. Defaults to `consentedge_`. */
  tablePrefix?: string;
  /**
   * How long a consent lasts on this site (protocol §7, "Validity"), until the app has read the
   * site's settings from core. Core is the one place the periods are kept: once read, they
   * decide. Defaults to `P1Y`.
   */
  consentValidity?: string;
  /**
   * Until the policy version in force has been read from core, treat the build's declarations as
   * the ones in force. For local development without core. Defaults to `false`: nothing is in
   * force, so no declaration is entitled from local state.
   */
  assumeBuildInForce?: boolean;
  /** Most subjects exchanged with core in one sync run. Defaults to 100. */
  maxSubjectsPerSync?: number;
  /**
   * How long an isolate may reuse the policy version in force it read from D1, in milliseconds.
   * Defaults to 30 seconds.
   */
  cacheTtlMs?: number;
  /** URL of the privacy portal. Defaults to `/user/` under `coreUrl`, where core serves it. */
  portalUrl?: string;
  /** Issuer expected in core's request signatures. Defaults to the origin of `coreUrl`. */
  coreIssuer?: string;
  /** Stores an export bundle (for example in R2) and returns where to download it. */
  deliverExport?: (bundle: ExportBundle) => Promise<ExportDownload>;
  /**
   * Run the SDK's maintenance (sync, deletions, requests, retention) on every `scheduled` event.
   * Defaults to `true`. With `false` the app calls `maintain()` itself.
   */
  maintainOnSchedule?: boolean;
  /** Told about failures of background work. The SDK itself logs nothing. */
  onError?: (failure: BackgroundError) => void;
}
