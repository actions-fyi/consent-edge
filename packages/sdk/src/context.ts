/**
 * The resolved configuration every module of the SDK works with. Internal.
 */
import {
  DEFAULT_SKEW_WINDOW_MS,
  ed25519Thumbprint,
  importPrivateJwk,
  isAppSlug,
  NOTICE_DOCUMENT,
  type Ed25519PublicJwk,
  type Instrument,
  type TokenSigner,
} from "@consentedge/schema";
import type { BackgroundError, ConsentedgeOptions, Generated } from "./config.ts";
import { migrate } from "./db/migrations.ts";
import { tableNames, type Tables } from "./db/tables.ts";
import { ConfigurationError } from "./errors.ts";

/** Default reconciliation limit: seven days. */
export const DEFAULT_RECONCILIATION_LIMIT_MS = 7 * 24 * 60 * 60 * 1000;

const DEFAULT_INSTRUMENT_DOCUMENTS: Partial<Record<Instrument, string>> = {
  contract: "terms",
  processor_agreement: "processing_agreement",
  confidentiality_terms: "data_use",
};

/** The app's signing key, imported once per isolate. */
export interface Signing {
  signer: TokenSigner;
  publicJwk: Ed25519PublicJwk;
}

/** Resolved configuration and shared state of one SDK instance. */
export interface Context {
  readonly app: string;
  /** Core's base URL without a trailing slash. */
  readonly coreUrl: string;
  /** Expected issuer of core's signatures, and the audience of the app's tokens. */
  readonly coreIssuer: string;
  readonly dashboardUrl: string;
  readonly db: D1Database;
  readonly t: Tables;
  readonly generated: Generated;
  readonly options: ConsentedgeOptions;
  readonly skewWindowMs: number;
  readonly reconciliationLimitMs: number | null;
  readonly disabledPurposes: ReadonlySet<string>;
  readonly instrumentDocuments: Partial<Record<Instrument, string>>;
  readonly noticeDocuments: readonly string[];
  readonly maxSubjectsPerSync: number;
  readonly cacheTtlMs: number;
  readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
  readonly now: () => number;
  /** Applies the SDK's migrations once per instance. Every database access awaits it first. */
  ready(): Promise<void>;
  /** The app's signing key. */
  signing(): Promise<Signing>;
  /** Reports a failure of background work to the app. Never throws. */
  report(area: BackgroundError["area"], error: unknown): void;
  /** Per-instance caches; see `state/snapshot.ts` and `verify.ts`. */
  readonly cache: Map<string, unknown>;
}

function parseSigningKey(key: ConsentedgeOptions["signingKey"]): {
  kty: string;
  crv?: string;
  x?: string;
  d?: string;
  kid?: string;
} {
  if (typeof key !== "string") return key;
  try {
    return JSON.parse(key) as { kty: string };
  } catch {
    // The key is a secret: say nothing about its content.
    throw new ConfigurationError("signingKey is not a JWK");
  }
}

function baseUrl(value: string, name: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigurationError(`${name} must be an absolute URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ConfigurationError(`${name} must be an http(s) URL`);
  }
  return url;
}

/** Checks the options and builds the context. Does no I/O. */
export function createContext(options: ConsentedgeOptions): Context {
  if (!isAppSlug(options.app)) throw new ConfigurationError("app must be an app slug");
  if (options.generated.manifest.app !== options.app) {
    throw new ConfigurationError("The generated manifest belongs to another app");
  }
  const core = baseUrl(options.coreUrl, "coreUrl");
  const coreUrl = `${core.origin}${core.pathname.replace(/\/+$/, "")}`;
  const now = options.now ?? Date.now;
  const t = tableNames(options.tablePrefix);
  const limit = options.reconciliationLimitMs;
  if (limit !== undefined && limit !== null && !(limit >= 0)) {
    throw new ConfigurationError("reconciliationLimitMs must not be negative");
  }

  const instrumentDocuments = { ...DEFAULT_INSTRUMENT_DOCUMENTS, ...options.instrumentDocuments };
  const noticeDocuments = options.noticeDocuments ?? [NOTICE_DOCUMENT];
  for (const document of Object.values(instrumentDocuments)) {
    // A notice is shown, never agreed to (legal rule N2): no instrument rests on accepting one.
    if (document === NOTICE_DOCUMENT || noticeDocuments.includes(document)) {
      throw new ConfigurationError("instrumentDocuments must not name a notice document");
    }
  }

  let ready: Promise<void> | undefined;
  let signing: Promise<Signing> | undefined;

  return {
    app: options.app,
    coreUrl,
    coreIssuer: options.coreIssuer ?? core.origin,
    dashboardUrl: baseUrl(options.dashboardUrl ?? `${coreUrl}/user/`, "dashboardUrl").href,
    db: options.db,
    t,
    generated: options.generated,
    options,
    skewWindowMs: options.skewWindowMs ?? DEFAULT_SKEW_WINDOW_MS,
    reconciliationLimitMs: limit === undefined ? DEFAULT_RECONCILIATION_LIMIT_MS : limit,
    disabledPurposes: new Set(options.disabledPurposes),
    instrumentDocuments,
    noticeDocuments,
    maxSubjectsPerSync: options.maxSubjectsPerSync ?? 100,
    cacheTtlMs: options.cacheTtlMs ?? 30_000,
    fetch: options.fetch ?? ((input, init) => fetch(input, init)),
    now,
    cache: new Map(),
    ready() {
      ready ??= migrate(options.db, t, now()).catch((error: unknown) => {
        ready = undefined;
        throw error;
      });
      return ready;
    },
    signing() {
      signing ??= (async () => {
        const jwk = parseSigningKey(options.signingKey);
        let privateKey: CryptoKey;
        try {
          privateKey = await importPrivateJwk(jwk);
        } catch {
          throw new ConfigurationError("signingKey is not an Ed25519 private JWK");
        }
        const x = jwk.x as string;
        const kid = jwk.kid ?? (await ed25519Thumbprint(x));
        return {
          signer: { privateKey, kid },
          publicJwk: { kty: "OKP", crv: "Ed25519", x, kid, alg: "EdDSA", use: "sig" },
        };
      })();
      return signing;
    },
    report(area, error) {
      try {
        options.onError?.({ area, error });
      } catch {
        // The app's reporter failed; there is nowhere left to report to.
      }
    },
  };
}
