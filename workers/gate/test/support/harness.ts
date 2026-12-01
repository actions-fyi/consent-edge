/**
 * The harness of the middleware's tests. The middleware runs in workerd with its real local KV
 * namespace and queue; the double of core and the test origin are Workers of the same runtime
 * (see vitest.config.ts). Nothing is faked: a test sets the doubles up over HTTP, calls the
 * middleware's handler, and looks at what the doubles received.
 */
import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import type {
  ConsentRequest,
  ConsentState,
  CspViolation,
  DriftReport,
  EventRecord,
  Finding,
  PolicyVersion,
  SiteSettings,
  StoredEvent,
  WaitingReportResponse,
} from "@consentedge/schema";
import { signVisitorCookie } from "@consentedge/schema";
import { resetMemoryCache } from "../../src/cache.ts";
import { loadKeys } from "../../src/keys.ts";
import worker from "../../src/index.ts";
import { resetReports } from "../../src/reports.ts";
import { PRIVACY_MD, testRouteMap, VARIABLES } from "./fixtures.ts";

/** The site as the browser knows it in the tests. */
export const SITE = "https://site.test";

/** A response of the middleware, read to its end, after everything it left for later ran. */
export interface Answer {
  status: number;
  headers: Headers;
  text: string;
  /** The `Set-Cookie` values. */
  setCookies: string[];
  json<T = unknown>(): T;
}

/** How a test calls the middleware. */
export interface CallOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** Cloudflare's location data of the request. */
  cf?: { country?: string; regionCode?: string };
  /** Variables that differ from the test configuration. */
  vars?: Partial<Env>;
  /** The cookies to send. */
  jar?: Jar;
}

/** A browser's cookies: what `Set-Cookie` stored, by name. */
export class Jar {
  readonly cookies = new Map<string, string>();

  /** Stores the cookies a response set, and removes the ones it expired. */
  take(setCookies: readonly string[]): void {
    for (const value of setCookies) {
      const [pair = ""] = value.split(";");
      const at = pair.indexOf("=");
      const name = pair.slice(0, at).trim();
      if (/;\s*max-age=0\b/i.test(value) || pair.slice(at + 1) === "") this.cookies.delete(name);
      else this.cookies.set(name, pair.slice(at + 1).trim());
    }
  }

  header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }
}

/** Calls the middleware and waits for what it does after the response. */
export async function call(path: string, options: CallOptions = {}): Promise<Answer> {
  const headers = new Headers(options.headers);
  if (options.jar && options.jar.cookies.size > 0 && !headers.has("cookie")) {
    headers.set("cookie", options.jar.header());
  }
  const request = new Request(`${SITE}${path}`, {
    method: options.method ?? "GET",
    headers,
    redirect: "manual",
    ...(options.body === undefined ? {} : { body: options.body }),
    cf: options.cf ?? { country: "DE" },
  } as RequestInit);
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    request as Parameters<typeof worker.fetch>[0],
    { ...env, ...options.vars },
    ctx,
  );
  const text = await response.text();
  await waitOnExecutionContext(ctx);
  const setCookies = response.headers.getSetCookie();
  options.jar?.take(setCookies);
  return {
    status: response.status,
    headers: response.headers,
    text,
    setCookies,
    json: <T>() => JSON.parse(text) as T,
  };
}

/** A page view: a browser navigation that accepts HTML. */
export function view(path: string, options: CallOptions = {}): Promise<Answer> {
  return call(path, {
    ...options,
    headers: {
      "sec-fetch-mode": "navigate",
      "sec-fetch-dest": "document",
      accept: "text/html",
      ...options.headers,
    },
  });
}

/** A request of a script: an API request. */
export function api(path: string, options: CallOptions = {}): Promise<Answer> {
  return call(path, {
    ...options,
    headers: { "sec-fetch-mode": "cors", accept: "application/json", ...options.headers },
  });
}

/** What the double of core holds. */
export interface CoreState {
  policy: { version: PolicyVersion; content: string } | null;
  events: StoredEvent[];
  proofs: Record<string, ConsentRequest>;
  observed: { content: string; observedAt: string }[];
  findings: Finding[];
  drift: DriftReport[];
  csp: { reports: CspViolation[]; receivedAt: string }[];
  merges: { anonymous: string; account: string; answer?: ConsentRequest }[];
  requests: { method: string; path: string; status: number }[];
  /** The middleware's latest report about records that wait, and every report it sent. */
  waiting: WaitingReportResponse | null;
  waitingReports: WaitingReportResponse[];
}

/** Sets the double of core up. */
export async function core(control: {
  reset?: boolean;
  policy?: { content: string; variables?: Record<string, string>; number?: number } | null;
  fail?: number;
  events?: EventRecord[];
  /** What an administrator set for the site in core. */
  settings?: Partial<SiteSettings>;
  /** Refuse this many `POST` requests whose path ends with `path`, with `status`. */
  refuse?: { path: string; status: number; times: number };
  /** The key set core publishes, for the requests it signs. */
  jwks?: unknown;
}): Promise<{ events: StoredEvent[]; version: PolicyVersion | null }> {
  const response = await fetch("https://core.test/__control", {
    method: "POST",
    body: JSON.stringify({ app: "example", ...control }),
  });
  return response.json();
}

/** Reads what the double of core holds. */
export async function coreState(): Promise<CoreState> {
  return (await fetch("https://core.test/__state")).json();
}

/** A page of the test origin. */
export interface OriginPage {
  status?: number;
  headers?: [string, string][];
  body?: string;
}

/** Sets the test origin up. */
export async function origin(control: {
  reset?: boolean;
  privacy?: string | null;
  routes?: unknown;
  pages?: Record<string, OriginPage>;
  assertionSeconds?: number;
  /** The site the app's assertions are made for. */
  audience?: string;
}): Promise<void> {
  await fetch("https://origin.test/__control", { method: "POST", body: JSON.stringify(control) });
}

/** One request the test origin received. */
export interface Seen {
  method: string;
  path: string;
  headers: Record<string, string>;
}

/** The requests the test origin received, without the ones for its well-known documents. */
export async function originSeen(): Promise<Seen[]> {
  const seen: Seen[] = await (await fetch("https://origin.test/__seen")).json();
  return seen.filter((request) => !request.path.startsWith("/.well-known/"));
}

/** Every request the test origin received. */
export async function originSeenAll(): Promise<Seen[]> {
  return (await fetch("https://origin.test/__seen")).json();
}

/** Empties the middleware's KV namespace and what its isolate holds in memory. */
export async function forget(): Promise<void> {
  resetMemoryCache();
  resetReports();
  for (;;) {
    const listed = await env.CACHE.list();
    await Promise.all(listed.keys.map((key) => env.CACHE.delete(key.name)));
    if (listed.list_complete) break;
  }
  for (;;) {
    const listed = await env.HELD.list();
    await Promise.all(listed.keys.map((key) => env.HELD.delete(key.name)));
    if (listed.list_complete) break;
  }
}

/** The keys of the messages the middleware holds for retry. */
export async function heldKeys(): Promise<string[]> {
  return (await env.HELD.list()).keys.map((key) => key.name);
}

/** Runs the middleware's scheduled run, as the cron trigger does, and waits for it. */
export async function runCron(vars: Partial<Env> = {}): Promise<void> {
  const ctx = createExecutionContext();
  await worker.scheduled(
    createScheduledController() as Parameters<typeof worker.scheduled>[0],
    { ...env, ...vars },
    ctx,
  );
  await waitOnExecutionContext(ctx);
}

/** An HTML page with a `Consentedge-Processed` header. */
export function html(body: string, processed?: string): OriginPage {
  return {
    headers: [
      ["content-type", "text/html; charset=utf-8"],
      ...(processed === undefined
        ? []
        : ([["Consentedge-Processed", processed]] as [string, string][])),
    ],
    body: `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`,
  };
}

/** A JSON answer with a `Consentedge-Processed` header. */
export function jsonPage(body: unknown, processed?: string): OriginPage {
  return {
    headers: [
      ["content-type", "application/json"],
      ...(processed === undefined
        ? []
        : ([["Consentedge-Processed", processed]] as [string, string][])),
    ],
    body: JSON.stringify(body),
  };
}

/**
 * Starts a test from nothing: empty doubles, an empty cache, and by default the test policy in
 * force (version 1) and the test route map served by the origin.
 */
export async function setUp(options: { policy?: boolean; routes?: boolean } = {}): Promise<void> {
  await quiet();
  await forget();
  await core({
    reset: true,
    ...(options.policy === false ? {} : { policy: { content: PRIVACY_MD, variables: VARIABLES } }),
  });
  await origin({
    reset: true,
    privacy: PRIVACY_MD,
    ...(options.routes === false ? {} : { routes: await testRouteMap() }),
    pages: { "/": html("<h1>Home</h1>", "") },
  });
}

/** Waits until `probe` returns something, for what the outbox delivers after a response. */
export async function until<T>(
  probe: () => Promise<T | undefined | false>,
  what = "condition",
): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const value = await probe();
    if (value !== undefined && value !== false) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Moves the cached documents past their freshness, so the next request refreshes them. */
export async function age(): Promise<void> {
  resetMemoryCache();
  const listed = await env.CACHE.list();
  for (const key of listed.keys) {
    let entry: unknown;
    try {
      entry = JSON.parse((await env.CACHE.get(key.name)) ?? "null");
    } catch {
      continue;
    }
    if (typeof entry !== "object" || entry === null || !("value" in entry) || !("at" in entry)) {
      continue;
    }
    if (typeof entry.at === "number") {
      await env.CACHE.put(key.name, JSON.stringify({ ...entry, at: entry.at - 3_600_000 }));
    }
  }
}

/** The data the consent page hands to its script. */
export interface PageData {
  post: string;
  policy: boolean;
  return: string;
  echo: { version: number; root?: string; offered: string[]; presented?: string[]; token: string };
}

/** Reads the data a consent page or merge prompt embeds for its script. */
export function pageData(answer: Answer): PageData {
  const json = /<script[^>]*id="consentedge-data"[^>]*>([\s\S]*?)<\/script>/.exec(answer.text)?.[1];
  if (json === undefined) throw new Error("The page has no data for its script");
  return JSON.parse(json) as PageData;
}

/** The text of a button of a page, by its ID. */
export function buttonText(answer: Answer, id: string): string {
  const text = new RegExp(`data-button="${id}"[^>]*>([^<]*)<`).exec(answer.text)?.[1];
  if (text === undefined) throw new Error(`The page has no button ${id}`);
  return text;
}

/**
 * What the page's script would record of a visitor who scrolls to the end, moves the pointer to
 * a button and clicks it. The button is at (280, 890), 160 by 40 pixels.
 */
export function clickCapture(id: string, text: string, policy = true): Record<string, unknown> {
  return {
    samples: [
      ["s", 400, 0, 600],
      ["m", 650, 300, 880],
      ["m", 666, 310, 900],
      ["d", 786, 312, 905],
      ["u", 871, 312, 905],
    ],
    dropped: 0,
    viewport: { width: 1280, height: 720 },
    policyEnd: policy ? 1200 : null,
    button: { id, text, rect: { x: 280, y: 890, width: 160, height: 40 } },
    activation: "pointer",
  };
}

/** Options of {@link choose}. */
export interface ChooseOptions extends CallOptions {
  /** The boxes ticked, for `allow_selected`. */
  selected?: string[];
  /** The consent page to open, with its query. Default: the plain consent page. */
  page?: string;
  /** Changes to the body the page would post. */
  change?: (body: Record<string, unknown>) => void | Promise<void>;
}

/**
 * Opens the consent page and presses a button on it, as the page's script would: the choice is
 * posted with the recorded interaction. Returns the answer to the post.
 */
export async function choose(
  jar: Jar,
  button: "allow_all" | "only_required" | "allow_selected" = "allow_all",
  options: ChooseOptions = {},
): Promise<Answer> {
  const { selected, change, page: path, ...rest } = options;
  const page = await view(path ?? "/.well-known/consentedge/consent?return=%2F", { ...rest, jar });
  if (page.status !== 200) throw new Error(`The consent page answered ${page.status}`);
  const data = pageData(page);
  const body: Record<string, unknown> = {
    ...data.echo,
    button,
    selected: selected ?? [],
    return: data.return,
    capture: clickCapture(button, buttonText(page, button)),
  };
  await change?.(body);
  return call(data.post, {
    ...rest,
    jar,
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
      ...rest.headers,
    },
    body: JSON.stringify(body),
  });
}

/** Waits until the outbox of the test before has been delivered: core hears nothing for a while. */
export async function quiet(): Promise<void> {
  let last = -1;
  let same = 0;
  for (let attempt = 0; attempt < 100 && same < 3; attempt += 1) {
    const count = (await coreState()).requests.length;
    same = count === last ? same + 1 : 0;
    last = count;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * A browser that holds a visitor cookie with the given state, signed with the middleware's
 * current key as the middleware would have signed it. For states a test cannot reach by
 * waiting, such as a consent given 300 days ago.
 */
export async function jarWith(state: ConsentState, maxAge = 3600): Promise<Jar> {
  const keys = await loadKeys(env);
  const jar = new Jar();
  jar.cookies.set(
    "__Host-consentedge",
    await signVisitorCookie(state, { ...keys.signer, issuer: SITE, maxAge }),
  );
  return jar;
}

/** A visitor's state with the given declarations allowed at `givenAt`, all presented. */
export function grantedState(
  subject: string,
  givenAt: string,
  granted: Record<string, number>,
): ConsentState {
  return {
    subject,
    policyVersion: 1,
    consentVersion: 1,
    answered: { version: 1, at: givenAt },
    presented: Object.keys(granted).toSorted(),
    grants: Object.fromEntries(
      Object.entries(granted).map(([id, revision]) => [
        id,
        { state: "granted" as const, revision, since: givenAt },
      ]),
    ),
  };
}

/** The subject a jar's visitor cookie names; `undefined` without one. */
export function visitorOf(jar: Jar): string | undefined {
  const payload = jar.cookies.get("__Host-consentedge")?.split(".")[1];
  if (payload === undefined) return undefined;
  const json = atob(payload.replaceAll("-", "+").replaceAll("_", "/"));
  return (JSON.parse(json) as { sub: string }).sub;
}

/** Waits until core holds `count` consent records of a subject, and returns them with the state. */
export async function consentsOf(
  subject: string | undefined,
  count = 1,
): Promise<{ state: CoreState; consents: Extract<StoredEvent, { type: "consent" }>[] }> {
  return until(async () => {
    const state = await coreState();
    const consents = state.events.filter(
      (event): event is Extract<StoredEvent, { type: "consent" }> =>
        event.type === "consent" && event.subject === subject,
    );
    return consents.length >= count && { state, consents };
  }, "the consent record at core");
}

/** Signs a browser in at the test origin: the app sets its session cookie and asserts the party. */
export async function signIn(jar: Jar, as = "u1", options: CallOptions = {}): Promise<Answer> {
  return api(`/login?as=${as}`, { ...options, jar });
}

/** The claims of the consent token the origin received with its latest request to `path`. */
export async function forwardedClaims(path: string): Promise<Record<string, unknown> | undefined> {
  const seen = (await originSeen()).findLast((request) => request.path === path);
  const token = seen?.headers["consentedge-consent"];
  const payload = token?.split(".")[1];
  if (payload === undefined) return undefined;
  return JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/"))) as Record<
    string,
    unknown
  >;
}
