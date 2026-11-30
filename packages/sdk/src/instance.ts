/**
 * The resolved configuration every module of the SDK works with: one instance per Worker `env`.
 * Internal.
 */
import {
  consentValidityMs,
  DEFAULT_CONSENT_VALIDITY,
  DeclarationSnapshotSchema,
  ed25519Thumbprint,
  importPrivateJwk,
  isAppSlug,
  RouteMapSchema,
  type Ed25519PublicJwk,
  type TokenSigner,
} from "@consentedge/schema";
import * as v from "valibot";
import { migrate } from "./db/migrations.ts";
import { tableNames, type Tables } from "./db/tables.ts";
import { ConfigurationError } from "./errors.ts";
import type { BackgroundError, Fetcher, Options } from "./options.ts";
import type { BuildDeclaration } from "./register.ts";
import { checkStores, type Store } from "./stores/store.ts";

/** The app's signing key, imported once per instance. */
export interface Signing {
  signer: TokenSigner;
  publicJwk: Ed25519PublicJwk;
}

/** Resolved configuration and shared state of one SDK instance. */
export interface Instance {
  readonly app: string;
  readonly options: Options;
  /** The Worker's `env`: stores find their bindings here. */
  readonly env: Readonly<Record<string, unknown>>;
  /** The build's declarations by ID. */
  readonly declarations: ReadonlyMap<string, BuildDeclaration>;
  /** For each declaration: itself and everything it depends on, directly or through others. */
  readonly reach: ReadonlyMap<string, ReadonlySet<string>>;
  readonly stores: readonly Store[];
  /** Core's base URL without a trailing slash. */
  readonly coreUrl: string;
  /** Expected issuer of core's signatures, and the audience of the app's tokens. */
  readonly coreIssuer: string;
  readonly siteOrigin: string;
  readonly portalUrl: string;
  /** The path of the endpoints for core, without a trailing slash; empty for the root. */
  readonly basePath: string;
  readonly db: D1Database;
  readonly t: Tables;
  readonly validityMs: number;
  readonly maxSubjectsPerSync: number;
  readonly cacheTtlMs: number;
  readonly fetch: Fetcher;
  readonly now: () => number;
  /** Applies the SDK's migrations once per instance. Every database access awaits it first. */
  ready(): Promise<void>;
  /** The app's signing key. */
  signing(): Promise<Signing>;
  /** Reports a failure of background work to the app. Never throws. */
  report(area: BackgroundError["area"], error: unknown): void;
  /** Per-instance caches. */
  readonly cache: Map<string, unknown>;
}

function parseSigningKey(key: Options["signingKey"]): {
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

function absoluteUrl(value: string, name: string): URL {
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

function reachOf(declarations: ReadonlyMap<string, BuildDeclaration>): Map<string, Set<string>> {
  const reach = new Map<string, Set<string>>();
  for (const id of declarations.keys()) {
    const seen = new Set<string>();
    const queue = [id];
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(...(declarations.get(next)?.dependsOn ?? []));
    }
    reach.set(id, seen);
  }
  return reach;
}

/**
 * The declarations whose data a withdrawal or erasure of `declaration` covers: the declaration
 * itself and every declaration that depends on it, directly or through others. Data of a
 * dependent declaration may be derived from the withdrawn one (a write admits labels within the
 * reach), and the dependent declaration is no longer entitled. Sorted.
 */
export function dependentsOf(inst: Pick<Instance, "reach">, declaration: string): string[] {
  const ids = new Set([declaration]);
  for (const [id, reach] of inst.reach) if (reach.has(declaration)) ids.add(id);
  return [...ids].toSorted();
}

function checkBuild(options: Options): Map<string, BuildDeclaration> {
  const { build } = options;
  if (!isAppSlug(build.app)) throw new ConfigurationError("build.app must be an app slug");
  if (typeof build.privacy !== "string" || build.privacy === "") {
    throw new ConfigurationError("build.privacy must be the content of PRIVACY.md");
  }
  if (!v.is(v.array(DeclarationSnapshotSchema), build.declarations)) {
    throw new ConfigurationError("build.declarations are not declaration snapshots");
  }
  if (!v.is(RouteMapSchema, build.routes) || build.routes.app !== build.app) {
    throw new ConfigurationError("build.routes is not the route map of this app");
  }
  const declarations = new Map(build.declarations.map((entry) => [entry.id, entry]));
  if (declarations.size !== build.declarations.length) {
    throw new ConfigurationError("build.declarations names a declaration twice");
  }
  for (const [feature, ids] of Object.entries(options.features ?? {})) {
    for (const id of ids) {
      if (!declarations.has(id)) {
        throw new ConfigurationError(`Feature ${feature} names a declaration the build lacks`);
      }
    }
  }
  if (options.identity !== undefined && !declarations.has(options.identity)) {
    throw new ConfigurationError("identity names a declaration the build lacks");
  }
  return declarations;
}

/** Checks the options and builds the instance. Does no I/O. */
export function createInstance(options: Options, env: object): Instance {
  const declarations = checkBuild(options);
  const core = absoluteUrl(options.coreUrl, "coreUrl");
  const coreUrl = `${core.origin}${core.pathname.replace(/\/+$/, "")}`;
  const site = absoluteUrl(options.siteOrigin, "siteOrigin");
  const now = options.now ?? Date.now;
  const t = tableNames(options.tablePrefix);
  const basePath = (options.basePath ?? "/consentedge").replace(/\/+$/, "");
  if (basePath !== "" && !/^(\/[A-Za-z0-9._~-]+)+$/.test(basePath)) {
    throw new ConfigurationError("basePath must be a path such as /consentedge");
  }
  let validityMs: number;
  try {
    validityMs = consentValidityMs(options.consentValidity ?? DEFAULT_CONSENT_VALIDITY);
  } catch {
    throw new ConfigurationError("consentValidity must be an ISO 8601 duration");
  }
  const stores = [...(options.stores ?? [])];
  checkStores(stores, declarations);

  let ready: Promise<void> | undefined;
  let signing: Promise<Signing> | undefined;

  return {
    app: options.build.app,
    options,
    env: env as Readonly<Record<string, unknown>>,
    declarations,
    reach: reachOf(declarations),
    stores,
    coreUrl,
    coreIssuer: options.coreIssuer ?? core.origin,
    siteOrigin: site.origin,
    portalUrl: absoluteUrl(options.portalUrl ?? `${coreUrl}/user/`, "portalUrl").href,
    basePath,
    db: options.db,
    t,
    validityMs,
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
