/**
 * Core as its administrators reach it: the admin API with a token of the admin sign-in. The
 * tests set core up with it and read what core holds.
 */
import type {
  ConsentProof,
  ConsentState,
  DriftReport,
  Finding,
  PolicyVersion,
  StoredDeletionTask,
  StoredEvent,
  WaitingReport,
} from "@consentedge/schema";
import { APP_ORIGIN, CORE_ORIGIN, IDP_ORIGIN, SITE_ORIGIN } from "./ports.ts";
import { SWITCH_PATH, type CoreMode } from "./switch.ts";

/** The app's slug: the `app` of its PRIVACY.md. */
export const APP = "example";

/** The privacy contact the tests name. Only they approve policy versions. */
export const PRIVACY_CONTACT = "privacy@example.org";

/** The values the policy's template variables are approved with. */
export const VARIABLES = {
  "controller.name": "Example Shop Ltd",
  "controller.email": "privacy@example.org",
};

async function json<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.url}: ${response.status} ${text}`);
  return (text === "" ? undefined : JSON.parse(text)) as T;
}

/** The header Cloudflare Access adds to every request of a signed-in administrator. */
export async function accessHeaders(
  email: string = PRIVACY_CONTACT,
): Promise<Record<string, string>> {
  const response = await fetch(`${IDP_ORIGIN}/token?email=${encodeURIComponent(email)}`, {
    method: "POST",
  });
  return { "cf-access-jwt-assertion": (await json<{ token: string }>(response)).token };
}

/** Calls the admin API as the privacy contact. */
export async function admin<T = unknown>(
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const response = await fetch(`${CORE_ORIGIN}/admin/api${path}`, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers: {
      ...(await accessHeaders()),
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  return json<T>(response);
}

/** How the app is registered: its key set, its endpoints and the site its middleware is on. */
const REGISTRATION = {
  jwksUrl: `${APP_ORIGIN}/.well-known/jwks.json`,
  baseUrl: `${APP_ORIGIN}/consentedge`,
  gateOrigin: SITE_ORIGIN,
};

/**
 * What a deployer does once: names the privacy contact and the template variable values, and
 * registers the app with its key set, its endpoints and the site its middleware stands on.
 */
export async function setUpCore(): Promise<void> {
  await admin("/setup", {
    method: "PUT",
    body: { privacyContact: PRIVACY_CONTACT, variables: VARIABLES },
  });
  await admin(`/apps/${APP}`, { method: "PUT", body: REGISTRATION });
}

/** The two periods of a site (protocol §7), as ISO 8601 durations. */
export interface Periods {
  validity: string;
  askAgainLead: string;
}

/** What a site has when nobody set anything: twelve months, and asking again 90 days before. */
export const DEFAULT_PERIODS: Periods = { validity: "P1Y", askAgainLead: "P90D" };

/** An administrator sets the two periods of the site, as on the site's form in the dashboard. */
export async function setPeriods(periods: Periods): Promise<void> {
  await admin(`/apps/${APP}`, { method: "PUT", body: { ...REGISTRATION, ...periods } });
}

/**
 * Cuts or restores the line to core (see switch.ts). While it is `down`, nothing here that
 * asks core works either.
 */
export async function setCore(mode: CoreMode): Promise<void> {
  const response = await fetch(`${CORE_ORIGIN}${SWITCH_PATH}?mode=${mode}`, { method: "POST" });
  if (!response.ok) throw new Error(`The line to core could not be set to ${mode}`);
}

/** The deletion tasks core holds for a party of the app, oldest first. */
export async function tasksOf(subject: string): Promise<StoredDeletionTask[]> {
  const answer = await admin<{ tasks: StoredDeletionTask[] }>(
    `/deletion-tasks?app=${APP}&subject=${encodeURIComponent(subject)}`,
  );
  return answer.tasks;
}

/** A data-subject request as the admin API lists it. */
export interface RequestRecord {
  id: string;
  kind: string;
  /** What core says of the request. An erasure is `completed` only when its tasks are done. */
  status: string;
  /** What the app last reported; `null` before its first report. */
  reportedStatus: string | null;
  /** The deletion tasks of the request that core holds, and how many of them are open. */
  tasks: { total: number; open: number };
}

/** The requests of a party of the app. */
export async function requestsOf(subject: string): Promise<RequestRecord[]> {
  const answer = await admin<{ requests: RequestRecord[] }>(
    `/requests?app=${APP}&subject=${encodeURIComponent(subject)}`,
  );
  return answer.requests;
}

/** What the middleware of the site last told core about records that wait (protocol §11). */
export async function waitingAtGate(): Promise<WaitingReport | undefined> {
  const answer = await admin<{ reports: (WaitingReport & { app: string; source: string })[] }>(
    "/waiting",
  );
  return answer.reports.find((report) => report.app === APP && report.source === "gate");
}

/** The app's policy versions, newest first. */
export async function versions(): Promise<PolicyVersion[]> {
  const answer = await admin<{ versions: { version: PolicyVersion }[] }>(
    `/apps/${APP}/policy/versions`,
  );
  return answer.versions.map((entry) => entry.version);
}

/** The numbers of the app's policy versions in one state, newest first. */
export async function versionsIn(state: PolicyVersion["state"]): Promise<number[]> {
  return (await versions()).filter((version) => version.state === state).map((v) => v.number);
}

/** The privacy contact approves a version through the admin API; it comes into force at once. */
export async function approve(number: number): Promise<void> {
  await admin(`/apps/${APP}/policy/versions/${number}/approve`, { body: { variables: VARIABLES } });
}

/** A finding as core keeps it: what was seen, how often, and when. */
export type FindingRecord = Finding & { key: string; count: number };

/** The findings core holds for the app. */
export async function findings(): Promise<FindingRecord[]> {
  return (await admin<{ findings: FindingRecord[] }>(`/findings?app=${APP}&limit=500`)).findings;
}

/** A drift report as core keeps it. */
export type DriftRecord = DriftReport & { key: string; count: number };

/** The drift reports core holds for the app. */
export async function drift(): Promise<DriftRecord[]> {
  return (await admin<{ reports: DriftRecord[] }>(`/drift?app=${APP}&limit=500`)).reports;
}

/** A party's records as core exports them. */
export interface Records {
  state: ConsentState;
  events: StoredEvent[];
}

/** Everything core holds about a party of the app: its consent state and its events. */
export function recordsOf(subject: string): Promise<Records> {
  return admin<Records>(`/export?app=${APP}&subject=${encodeURIComponent(subject)}`);
}

/** What core answers about a stored proof of consent. */
export interface ProofInspection {
  event: StoredEvent | null;
  proof: ConsentProof;
  verification: { ok: boolean };
  receipt: { verified: boolean; signer: "gate" | "core" };
  landingWithinButton: boolean | null;
  read: { endReached: boolean };
}

/** A stored proof, verified again by core, with the receipt check. */
export function proofOf(id: string): Promise<ProofInspection> {
  return admin<ProofInspection>(`/apps/${APP}/consents/${encodeURIComponent(id)}`);
}
