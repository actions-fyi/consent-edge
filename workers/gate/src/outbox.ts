/**
 * The outbox: everything the middleware sends to core goes into a queue after the response and
 * is delivered by the queue consumer (queue.ts), in batches and with retries. A consent record
 * is therefore not lost when core is unreachable at the moment the visitor chooses.
 */
import type {
  ConsentRequest,
  CspViolation,
  DriftReport,
  EventInput,
  Finding,
  MergeRequest,
  Timestamp,
} from "@consentedge/schema";
import { errorCode, log } from "./log.ts";

/** One message of the outbox. */
export type OutboxMessage =
  /** A consent record with its proof and receipt (`POST /v1/apps/{app}/consents`). */
  | { kind: "consent"; request: ConsentRequest }
  /** Records that need no proof: withdrawals and erasure requests (`POST /v1/events`). */
  | { kind: "events"; events: EventInput[] }
  /** An identity merge, with the user's answer if there were conflicts. */
  | { kind: "merge"; request: MergeRequest }
  | { kind: "findings"; findings: Finding[] }
  | { kind: "drift"; reports: DriftReport[] }
  | { kind: "csp"; reports: CspViolation[]; receivedAt: Timestamp };

/** Puts messages into the outbox. A failure is logged; the response never depends on it. */
export async function enqueue(
  env: Pick<Env, "OUTBOX">,
  messages: readonly OutboxMessage[],
): Promise<void> {
  if (messages.length === 0) return;
  try {
    await env.OUTBOX.sendBatch(messages.map((body) => ({ body })));
  } catch (error) {
    log("outbox_unavailable", { code: errorCode(error), count: messages.length });
  }
}
