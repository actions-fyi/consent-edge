/**
 * What the end-to-end tests need around the browser: setting the doubles up over HTTP, and
 * reading what the double of core received.
 */
import type {
  ConsentRequest,
  CspViolation,
  DriftReport,
  Finding,
  Jwks,
  StoredEvent,
} from "@consentedge/schema";
import { expect, type BrowserContext } from "@playwright/test";
import { PRIVACY_MD, testRouteMap, VARIABLES } from "../../test/support/fixtures.ts";
import { APP_ORIGIN, CORE_ORIGIN, SITE_ORIGIN } from "./ports.ts";

/** The middleware's own paths the tests name. */
export const CONSENT_PATH = "/.well-known/consentedge/consent";
export const POLICY_PATH = "/.well-known/consentedge/policy";
/** The visitor cookie on a plain `http:` site: without the `__Host-` prefix (protocol §12). */
export const VISITOR_COOKIE = "consentedge";

/**
 * The URL of the consent page with the page to return to, whatever that is.
 * Matches "http://localhost:8785/.well-known/consentedge/consent?return=%2Fstats".
 * Rejects "http://localhost:8785/stats".
 */
export const ON_CONSENT_PAGE = /\/\.well-known\/consentedge\/consent\?return=[^&#]+$/;

/**
 * A key press sample of a trace (protocol §7): a time and the class of the key, never the key.
 * Matches "k120,t". Rejects "k120,KeyA" and "m16,310,900".
 */
export const KEY_SAMPLE = /^k\d+,[tesapo]$/;

/**
 * A device subject: `device:` and 128 random bits in base64url.
 * Matches "device:Zm9vYmFyYmF6cXV4MTIzNA". Rejects "person:example/u1".
 */
export const DEVICE_SUBJECT = /^device:[A-Za-z0-9_-]{22}$/;

/** Runs `step` for each item, one after the other. */
export function inTurn<T>(items: readonly T[], step: (item: T) => Promise<unknown>): Promise<void> {
  return items.reduce<Promise<void>>(
    (before, item) => before.then(async () => void (await step(item))),
    Promise.resolve(),
  );
}

/** A page of the test origin. */
export interface OriginPage {
  status?: number;
  headers?: [string, string][];
  body?: string;
}

async function post(url: string, body: unknown): Promise<void> {
  const response = await fetch(url, { method: "POST", body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`${new URL(url).pathname} answered ${response.status}`);
}

/**
 * Puts the test policy in force at the double of core, and makes the test origin serve it with
 * the test route map. Called once per run: the middleware caches both.
 */
export async function seed(): Promise<void> {
  await post(`${CORE_ORIGIN}/__control`, {
    reset: true,
    app: "example",
    policy: { content: PRIVACY_MD, variables: VARIABLES },
  });
  await post(`${APP_ORIGIN}/__control`, {
    reset: true,
    privacy: PRIVACY_MD,
    routes: await testRouteMap(),
  });
}

/** Makes the test origin answer the given paths. */
export async function pages(added: Record<string, OriginPage>): Promise<void> {
  await post(`${APP_ORIGIN}/__control`, { pages: added });
}

/** An HTML page of the app. `processed` is its `Consentedge-Processed` header. */
export function html(body: string, processed = ""): OriginPage {
  return {
    headers: [
      ["content-type", "text/html; charset=utf-8"],
      ["Consentedge-Processed", processed],
    ],
    body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test app</title></head><body>${body}</body></html>`,
  };
}

/** What the double of core holds. */
export interface CoreState {
  events: StoredEvent[];
  proofs: Record<string, ConsentRequest>;
  findings: Finding[];
  drift: DriftReport[];
  csp: { reports: CspViolation[]; receivedAt: string }[];
}

/** Reads what the double of core holds. */
export async function coreState(): Promise<CoreState> {
  return (await (await fetch(`${CORE_ORIGIN}/__state`)).json()) as CoreState;
}

/** The middleware's public keys, as the site publishes them. */
export async function gateKeys(): Promise<Jwks> {
  const response = await fetch(`${SITE_ORIGIN}/.well-known/consentedge/gate-jwks.json`);
  return (await response.json()) as Jwks;
}

/** The subject the browser's visitor cookie names; `undefined` without the cookie. */
export async function visitorOf(context: BrowserContext): Promise<string | undefined> {
  const cookie = (await context.cookies()).find((held) => held.name === VISITOR_COOKIE);
  const payload = cookie?.value.split(".")[1];
  if (payload === undefined) return undefined;
  return (JSON.parse(Buffer.from(payload, "base64url").toString()) as { sub: string }).sub;
}

/**
 * Waits until the double of core holds the consent record of a subject, which the middleware
 * sends after the response, and returns what core received: the record, its proof, its receipt.
 */
export async function consentOf(
  subject: string | undefined,
): Promise<{ event: Extract<StoredEvent, { type: "consent" }>; request: ConsentRequest }> {
  let found:
    | { event: Extract<StoredEvent, { type: "consent" }>; request: ConsentRequest }
    | undefined;
  await expect
    .poll(
      async () => {
        const state = await coreState();
        const event = state.events.findLast(
          (held): held is Extract<StoredEvent, { type: "consent" }> =>
            held.type === "consent" && held.subject === subject,
        );
        const request = event && state.proofs[event.id];
        if (event && request) found = { event, request };
        return found !== undefined;
      },
      { timeout: 20_000, message: "the consent record at core" },
    )
    .toBe(true);
  if (!found) throw new Error("unreachable");
  return found;
}

/** Waits until core holds a finding that matches, and returns it. */
export async function findingOf(match: (finding: Finding) => boolean): Promise<Finding> {
  let found: Finding | undefined;
  await expect
    .poll(
      async () => {
        found = (await coreState()).findings.find(match);
        return found !== undefined;
      },
      { timeout: 20_000, message: "the finding at core" },
    )
    .toBe(true);
  if (!found) throw new Error("unreachable");
  return found;
}
