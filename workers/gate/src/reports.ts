/**
 * Findings and drift reports of the request path (protocol §12). The same thing is usually seen
 * on every request, so the isolate counts and sends each distinct finding at most once a minute,
 * with the number of times it was seen since.
 */
import {
  DriftReportSchema,
  findingKey,
  FindingSchema,
  toTimestamp,
  type DriftReport,
  type Finding,
} from "@consentedge/schema";
import * as v from "valibot";
import { enqueue, type OutboxMessage } from "./outbox.ts";

/** How long the isolate holds back a finding it has just sent. */
export const REPORT_INTERVAL_MS = 60_000;
/** Most distinct findings and reports the isolate keeps counts for. */
const MAX_TRACKED = 2000;

interface Tracked<T> {
  item: T;
  count: number;
  sentAt: number | undefined;
}

const findings = new Map<string, Tracked<Omit<Finding, "count" | "seenAt">>>();
const drift = new Map<string, Tracked<Omit<DriftReport, "count" | "seenAt">>>();

/** Most Content-Security-Policy violations an isolate passes on to core in one minute. */
export const CSP_BUDGET_PER_MINUTE = 300;

let cspWindow = { start: 0, taken: 0 };

/**
 * The violations of a report that fit the isolate's budget of this minute; the rest is dropped.
 * Browsers report without a session and without proof, so the intake is bounded here, and what
 * core keeps is bounded there.
 */
export function takeCspBudget<T>(violations: readonly T[], now: number): T[] {
  if (now - cspWindow.start >= REPORT_INTERVAL_MS) cspWindow = { start: now, taken: 0 };
  const room = Math.max(0, CSP_BUDGET_PER_MINUTE - cspWindow.taken);
  const taken = violations.slice(0, room);
  cspWindow.taken += taken.length;
  return taken;
}

/** Forgets the counts the isolate holds. For tests. */
export function resetReports(): void {
  findings.clear();
  drift.clear();
  cspWindow = { start: 0, taken: 0 };
}

function track<T>(map: Map<string, Tracked<T>>, key: string, item: T): void {
  const tracked = map.get(key);
  if (tracked) {
    tracked.count += 1;
    return;
  }
  if (map.size >= MAX_TRACKED) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, { item, count: 1, sentAt: undefined });
}

function due<T>(map: Map<string, Tracked<T>>, now: number): { item: T; count: number }[] {
  const ready: { item: T; count: number }[] = [];
  for (const tracked of map.values()) {
    if (tracked.count === 0) continue;
    if (tracked.sentAt !== undefined && now - tracked.sentAt < REPORT_INTERVAL_MS) continue;
    ready.push({ item: tracked.item, count: tracked.count });
    tracked.count = 0;
    tracked.sentAt = now;
  }
  return ready;
}

/** A finding as the request path states it: without count and time. */
export type FindingInput = Omit<Finding, "count" | "seenAt">;
/** A drift report as the request path states it. */
export type DriftInput = Omit<DriftReport, "count" | "seenAt">;

/** Notes a finding. One that would not be a valid finding (an odd name or path) is dropped. */
export function noteFinding(input: FindingInput): void {
  if (!v.is(FindingSchema, { ...input, count: 1, seenAt: toTimestamp(0) })) return;
  track(findings, findingKey(input), input);
}

/** Notes a drift report. */
export function noteDrift(input: DriftInput): void {
  if (!v.is(DriftReportSchema, { ...input, count: 1, seenAt: toTimestamp(0) })) return;
  const key = [
    input.kind,
    input.method,
    input.path,
    input.declarations.join(","),
    input.policyVersion,
  ];
  track(drift, key.join("\n"), input);
}

/** Sends what is due to the outbox. Called after the response. */
export async function flushReports(env: Pick<Env, "OUTBOX">, now: number): Promise<void> {
  const seenAt = toTimestamp(now);
  const messages: OutboxMessage[] = [];
  const dueFindings = due(findings, now).map(({ item, count }) =>
    Object.assign({ count, seenAt }, item),
  );
  const dueDrift = due(drift, now).map(({ item, count }) => Object.assign({ count, seenAt }, item));
  // A queue message holds 128 KB: findings travel in small groups.
  for (let at = 0; at < dueFindings.length; at += 50) {
    messages.push({ kind: "findings", findings: dueFindings.slice(at, at + 50) });
  }
  for (let at = 0; at < dueDrift.length; at += 50) {
    messages.push({ kind: "drift", reports: dueDrift.slice(at, at + 50) });
  }
  await enqueue(env, messages);
}
