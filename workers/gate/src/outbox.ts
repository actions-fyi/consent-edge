/**
 * The outbox: everything the middleware sends to core goes into a queue and is delivered by the
 * queue consumer (queue.ts), in batches and with retries. A consent record is therefore not lost
 * when core is unreachable at the moment the visitor chooses. Reports are queued after the
 * response. A record of a choice is queued before the response: the queue is not core, so no page
 * view waits for the backend, and the choice takes effect only when its record is on its way.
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

/**
 * Puts messages into the outbox and says whether the queue took them. A record of a choice goes
 * this way: the caller does not let the choice take effect when the answer is false, because a
 * consent without a record would be a consent nobody can show.
 */
export async function send(
  env: Pick<Env, "OUTBOX">,
  messages: readonly OutboxMessage[],
): Promise<boolean> {
  if (messages.length === 0) return true;
  try {
    await env.OUTBOX.sendBatch(messages.map((body) => ({ body })));
    return true;
  } catch (error) {
    log("outbox_unavailable", { code: errorCode(error), count: messages.length });
    return false;
  }
}

/**
 * Puts reports into the outbox after a response. A failure is logged and the reports are lost;
 * no response depends on it. Records of choices use {@link send}.
 */
export async function enqueue(
  env: Pick<Env, "OUTBOX">,
  messages: readonly OutboxMessage[],
): Promise<void> {
  await send(env, messages);
}
