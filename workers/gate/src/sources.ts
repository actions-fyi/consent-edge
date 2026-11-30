/**
 * The documents the middleware decides with: the policy in force (from core), the app's route
 * map and key set (from the app). All are cached (see cache.ts); and the app's served
 * `PRIVACY.md` is observed and new content reported to core (protocol §6, §12).
 */
import {
  APP_WELL_KNOWN,
  buildPath,
  consentedgeSectionLanguage,
  fetchJwks,
  hashPolicy,
  hashString,
  JWKS_PATH,
  MAX_PRIVACY_MD_LENGTH,
  parsePrivacyMd,
  PolicyInForceResponseSchema,
  ROUTES,
  RouteMapSchema,
  snapshotDeclarations,
  toTimestamp,
  withConsentedgeSection,
  type ConsentedgeSectionLanguage,
  type DeclarationSnapshot,
  type Jwks,
  type Policy,
  type PolicyInForceResponse,
  type PolicyObservedRequest,
  type PolicyVersion,
  type RouteMap,
} from "@consentedge/schema";
import * as v from "valibot";
import { cached, cacheKey, invalidate, periodically } from "./cache.ts";
import { callCore, CoreError } from "./core-client.ts";
import { log } from "./log.ts";
import { fetchFromOrigin, OriginError, originUrl, readLimited } from "./origin.ts";
import type { Runtime } from "./runtime.ts";

/** The policy version in force, ready to decide and to render with. */
export interface PolicyBundle {
  version: PolicyVersion;
  /** The policy as parsed from the version's text, with consentedge's own section appended. */
  policy: Policy;
  /** The declarations to decide with, consentedge's own included, sorted by ID. */
  declarations: DeclarationSnapshot[];
  /** The language of the middleware's own texts: that of the policy. */
  language: ConsentedgeSectionLanguage;
  /** The variable values the version was approved with. */
  variables: Readonly<Record<string, string>>;
}

async function loadPolicyInForce(runtime: Runtime): Promise<PolicyInForceResponse | null> {
  const response = await callCore(
    runtime,
    "GET",
    buildPath(ROUTES.policyInForce, { app: runtime.config.app }),
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new CoreError(response.status);
  return v.parse(PolicyInForceResponseSchema, await response.json());
}

let bundled: { key: string; bundle: PolicyBundle | null } | undefined;

async function bundle(inForce: PolicyInForceResponse): Promise<PolicyBundle | null> {
  const key = `${inForce.version.app}:${inForce.version.number}:${inForce.version.root}`;
  if (bundled?.key === key) return bundled.bundle;
  const parsed = parsePrivacyMd(inForce.content);
  let result: PolicyBundle | null = null;
  if (parsed.ok && (await hashPolicy(parsed.policy)) === inForce.version.root) {
    const policy = withConsentedgeSection(parsed.policy);
    result = {
      version: inForce.version,
      policy,
      declarations: await snapshotDeclarations(policy),
      language: consentedgeSectionLanguage(policy.locale),
      variables: inForce.version.variables ?? {},
    };
  } else {
    // A text that is not the one core hashed cannot be shown as the approved policy.
    log("policy_unreadable", { code: parsed.ok ? "root_mismatch" : "invalid" });
  }
  bundled = { key, bundle: result };
  return result;
}

/**
 * The policy version in force; `null` when core has none, when it was never fetched and core
 * does not answer, or when its text is not what core hashed. Then no optional declaration is
 * offered.
 */
export async function policyInForce(runtime: Runtime): Promise<PolicyBundle | null> {
  const inForce = await cached(runtime, "policy", () => loadPolicyInForce(runtime));
  if (!inForce || inForce.version.app !== runtime.config.app) return null;
  return bundle(inForce);
}

async function loadRouteMap(runtime: Runtime): Promise<RouteMap | null> {
  const response = await fetchFromOrigin(runtime, APP_WELL_KNOWN.routeMap, {
    accept: "application/json",
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new OriginError(`status_${response.status}`);
  const map = v.parse(RouteMapSchema, JSON.parse(await readLimited(response, 4_000_000)));
  if (map.app !== runtime.config.app) throw new OriginError("foreign_route_map");
  return map;
}

/**
 * The app's route map (protocol §13); `null` when the app serves none or the site has no SDK.
 * Without a map no request can be validated before it is forwarded.
 */
export async function routeMapOfApp(runtime: Runtime): Promise<RouteMap | null> {
  if (runtime.config.policySource !== "served") return null;
  return (await cached(runtime, "routes", () => loadRouteMap(runtime))) ?? null;
}

function loadAppKeys(runtime: Runtime): Promise<Jwks> {
  return fetchJwks(originUrl(runtime, JWKS_PATH), (url, init) =>
    fetch(url, { ...init, redirect: "manual" }),
  );
}

/** The app's public keys, against which identity assertions verify; empty when unavailable. */
export async function appKeys(runtime: Runtime): Promise<Jwks> {
  return (await cached(runtime, "app-keys", () => loadAppKeys(runtime))) ?? { keys: [] };
}

/** Fetches the app's keys again after the response: an assertion named a key the set lacks. */
export function refreshAppKeys(runtime: Runtime): void {
  invalidate(runtime, "app-keys", () => loadAppKeys(runtime));
}

async function observe(runtime: Runtime): Promise<void> {
  const response = await fetchFromOrigin(runtime, APP_WELL_KNOWN.privacy, {
    accept: "text/markdown",
  });
  if (!response.ok) throw new OriginError(`status_${response.status}`);
  const content = await readLimited(response, MAX_PRIVACY_MD_LENGTH);
  const hash = await hashString(content);
  const key = cacheKey(runtime, "observed");
  if ((await runtime.env.CACHE.get(key)) === hash) return;
  const body: PolicyObservedRequest = { content, observedAt: toTimestamp(runtime.now) };
  const reported = await callCore(
    runtime,
    "POST",
    buildPath(ROUTES.policyObserved, { app: runtime.config.app }),
    body,
  );
  if (!reported.ok) throw new CoreError(reported.status);
  // Core has seen this content, whatever it made of it. It is not sent again until it changes.
  await runtime.env.CACHE.put(key, hash);
}

/**
 * Reads the `PRIVACY.md` the app serves and hands new content to core (protocol §6), after the
 * response and at most once per cache period. Core versions it; the version in force changes
 * only when the privacy contact approves.
 */
export function observePolicy(runtime: Runtime): void {
  if (runtime.config.policySource !== "served") return;
  periodically(runtime, "observe", () => observe(runtime));
}
