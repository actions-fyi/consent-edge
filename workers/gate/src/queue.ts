/**
 * The consumer of the outbox: delivers to core in batches (protocol §11). Findings, drift
 * reports and Content-Security-Policy reports of one batch are merged before they are sent.
 * A message core cannot take now is retried. One core refuses for good is dropped and logged;
 * if it was a record of a choice, the state the middleware computed from it is dropped as well
 * (`dropUnrecorded`), so that nothing is processed on a consent of which no record exists.
 *
 * A message that runs out of retries goes to the dead-letter queue. This Worker consumes that
 * queue as well (held.ts): the message is kept in durable storage and offered
 * to core again by the scheduled run (held.ts). Nothing is lost there.
 */
import {
  buildPath,
  ConsentResponseSchema,
  EventsBatchResponseSchema,
  findingKey,
  isTransientRejection,
  MAX_REPORT_ENTRIES,
  MergeResponseSchema,
  ROUTES,
  subjectKind,
  type CspViolation,
  type DriftReport,
  type Finding,
  type Timestamp,
} from "@consentedge/schema";
import * as v from "valibot";
import { callCore } from "./core-client.ts";
import { errorCode, log } from "./log.ts";
import { storeMergeOutcome } from "./merge-state.ts";
import type { OutboxMessage } from "./outbox.ts";
import { dropUnrecorded, storePartyState } from "./party.ts";
import type { Runtime } from "./runtime.ts";

type Outcome = "done" | "retry" | "dropped";

function outcomeOf(status: number): Outcome {
  if (status >= 200 && status < 300) return "done";
  return status >= 500 || status === 429 || status === 408 || status === 401 ? "retry" : "dropped";
}

async function post(runtime: Runtime, path: string, body: unknown): Promise<Response | Outcome> {
  try {
    return await callCore(runtime, "POST", path, body);
  } catch (error) {
    log("core_unreachable", { code: errorCode(error) });
    return "retry";
  }
}

async function postAll(runtime: Runtime, path: string, bodies: unknown[]): Promise<Outcome> {
  let result: Outcome = "done";
  for (const body of bodies) {
    const response = await post(runtime, path, body);
    const outcome = typeof response === "string" ? response : outcomeOf(response.status);
    if (outcome === "retry") return "retry";
    if (outcome === "dropped") result = "dropped";
  }
  return result;
}

function chunks<T>(items: T[]): T[][] {
  const result: T[][] = [];
  for (let at = 0; at < items.length; at += MAX_REPORT_ENTRIES) {
    result.push(items.slice(at, at + MAX_REPORT_ENTRIES));
  }
  return result;
}

function later(a: Timestamp, b: Timestamp): Timestamp {
  return a > b ? a : b;
}

/** Merges findings that are the same thing seen again: counts add up, the latest time stays. */
export function mergeFindings(findings: readonly Finding[]): Finding[] {
  const merged = new Map<string, Finding>();
  for (const finding of findings) {
    const key = findingKey(finding);
    const held = merged.get(key);
    merged.set(
      key,
      held
        ? { ...held, count: held.count + finding.count, seenAt: later(held.seenAt, finding.seenAt) }
        : finding,
    );
  }
  return [...merged.values()];
}

/** Merges drift reports of the same kind, route, declarations and policy version. */
export function mergeDrift(reports: readonly DriftReport[]): DriftReport[] {
  const merged = new Map<string, DriftReport>();
  for (const report of reports) {
    const key = [
      report.kind,
      report.method,
      report.path,
      report.declarations.join(","),
      report.policyVersion,
    ].join("\n");
    const held = merged.get(key);
    merged.set(
      key,
      held
        ? { ...held, count: held.count + report.count, seenAt: later(held.seenAt, report.seenAt) }
        : report,
    );
  }
  return [...merged.values()];
}

/**
 * Drops the state the middleware computed from records core refused for good. A failure here is
 * logged: the refusal itself stands, and the party's state is renewed from core in time anyway.
 */
async function unrecord(runtime: Runtime, subjects: readonly string[]): Promise<void> {
  for (const subject of new Set(subjects)) {
    try {
      await dropUnrecorded(runtime, subject);
    } catch (error) {
      log("unrecorded_not_dropped", { code: errorCode(error) });
    }
  }
}

async function deliverConsent(
  runtime: Runtime,
  message: Extract<OutboxMessage, { kind: "consent" }>,
): Promise<Outcome> {
  const path = buildPath(ROUTES.consents, { app: runtime.config.app });
  const response = await post(runtime, path, message.request);
  if (typeof response === "string") return response;
  const outcome = outcomeOf(response.status);
  if (outcome === "dropped") await unrecord(runtime, [message.request.event.subject]);
  if (outcome !== "done") return outcome;
  const parsed = v.safeParse(ConsentResponseSchema, await response.json());
  // Core's state of a signed-in party replaces the one the middleware computed for itself.
  if (parsed.success && subjectKind(parsed.output.state.subject) !== "device") {
    await storePartyState(runtime, parsed.output.state);
  }
  return "done";
}

async function deliverEvents(
  runtime: Runtime,
  message: Extract<OutboxMessage, { kind: "events" }>,
): Promise<Outcome> {
  const response = await post(runtime, buildPath(ROUTES.events), { events: message.events });
  if (typeof response === "string") return response;
  const outcome = outcomeOf(response.status);
  if (outcome === "dropped") {
    await unrecord(
      runtime,
      message.events.map((event) => event.subject),
    );
  }
  if (outcome !== "done") return outcome;
  const parsed = v.safeParse(EventsBatchResponseSchema, await response.json());
  if (!parsed.success) return "done";
  const rejected = parsed.output.results.flatMap((result, index) =>
    result.status === "rejected" ? [{ reason: result.reason, event: message.events[index] }] : [],
  );
  if (rejected.some(({ reason }) => isTransientRejection(reason))) return "retry";
  for (const { reason } of rejected) log("event_rejected", { code: reason });
  await unrecord(
    runtime,
    rejected.flatMap(({ event }) => (event ? [event.subject] : [])),
  );
  return rejected.length > 0 ? "dropped" : "done";
}

async function deliverMerge(
  runtime: Runtime,
  message: Extract<OutboxMessage, { kind: "merge" }>,
): Promise<Outcome> {
  const path = buildPath(ROUTES.merges, { app: runtime.config.app });
  const response = await post(runtime, path, message.request);
  if (typeof response === "string") return response;
  const outcome = outcomeOf(response.status);
  // A refused merge answer is a consent of the account that was not recorded.
  if (outcome === "dropped" && message.request.answer) {
    await unrecord(runtime, [message.request.account]);
  }
  if (outcome !== "done") return outcome;
  const parsed = v.safeParse(MergeResponseSchema, await response.json());
  if (!parsed.success) return "dropped";
  await storeMergeOutcome(runtime, message.request, parsed.output);
  return "done";
}

/**
 * Delivers one batch of the outbox. Returns the outcome per message, in order: the caller
 * acknowledges or retries each.
 */
export async function deliver(
  runtime: Runtime,
  messages: readonly OutboxMessage[],
): Promise<Outcome[]> {
  const outcomes: Outcome[] = Array.from({ length: messages.length }, () => "done");
  const set = (kind: OutboxMessage["kind"], outcome: Outcome): void => {
    messages.forEach((message, index) => {
      if (message.kind === kind) outcomes[index] = outcome;
    });
  };
  const { app } = runtime.config;

  const findings = mergeFindings(
    messages.flatMap((message) => (message.kind === "findings" ? message.findings : [])),
  );
  if (findings.length > 0) {
    const bodies = chunks(findings).map((part) => ({ findings: part }));
    set("findings", await postAll(runtime, buildPath(ROUTES.findings, { app }), bodies));
  }

  const drift = mergeDrift(
    messages.flatMap((message) => (message.kind === "drift" ? message.reports : [])),
  );
  if (drift.length > 0) {
    const bodies = chunks(drift).map((part) => ({ reports: part }));
    set("drift", await postAll(runtime, buildPath(ROUTES.drift, { app }), bodies));
  }

  const violations: CspViolation[] = [];
  let receivedAt: Timestamp | undefined;
  for (const message of messages) {
    if (message.kind !== "csp") continue;
    violations.push(...message.reports);
    receivedAt = receivedAt ? later(receivedAt, message.receivedAt) : message.receivedAt;
  }
  if (violations.length > 0 && receivedAt !== undefined) {
    const bodies = chunks(violations).map((part) => ({ reports: part, receivedAt }));
    set("csp", await postAll(runtime, buildPath(ROUTES.cspReports, { app }), bodies));
  }

  for (const [index, message] of messages.entries()) {
    if (message.kind === "consent") outcomes[index] = await deliverConsent(runtime, message);
    else if (message.kind === "events") outcomes[index] = await deliverEvents(runtime, message);
    else if (message.kind === "merge") outcomes[index] = await deliverMerge(runtime, message);
  }
  return outcomes;
}

/**
 * The delay before a message is tried again: at once the first time, then longer with every
 * attempt, 15 minutes at most.
 */
export function retryDelaySeconds(attempts: number): number {
  return attempts <= 1 ? 0 : Math.min(15 * 60, 5 * 2 ** (attempts - 2));
}

/** Handles one batch of the queue. */
export async function consume(batch: MessageBatch<OutboxMessage>, runtime: Runtime): Promise<void> {
  const outcomes = await deliver(
    runtime,
    batch.messages.map((message) => message.body),
  );
  for (const [index, message] of batch.messages.entries()) {
    const outcome = outcomes[index];
    if (outcome === "retry") {
      const delaySeconds = retryDelaySeconds(message.attempts);
      if (delaySeconds === 0) message.retry();
      else message.retry({ delaySeconds });
    } else {
      if (outcome === "dropped") log("outbox_dropped", { kind: message.body.kind });
      message.ack();
    }
  }
}
