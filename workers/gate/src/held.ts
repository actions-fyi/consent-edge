/**
 * Records that wait (protocol §11, "Waiting records"). A message of the outbox that ran out of
 * retries arrives in the dead-letter queue. Nothing may be lost there: this Worker consumes that
 * queue too, keeps each message in durable storage (the `HELD` namespace) and offers it to core
 * again on its scheduled run, until core takes it or refuses it for good. While a record waits,
 * the choice it records stays in effect (party.ts).
 *
 * After each intake and each run the Worker tells core how many records wait and since when.
 */
import { buildPath, ROUTES, toTimestamp, type WaitingReport } from "@consentedge/schema";
import * as v from "valibot";
import { callCore } from "./core-client.ts";
import { errorCode, log } from "./log.ts";
import type { OutboxMessage } from "./outbox.ts";
import { deliver } from "./queue.ts";
import type { Runtime } from "./runtime.ts";

/** Most held messages one scheduled run offers to core. The rest waits for the next run. */
export const HELD_PER_RUN = 100;
/** How many held messages are offered to core together. */
const HELD_CHUNK = 25;
/** The digits of the time in a key, so that keys sort by time. */
const TIME_DIGITS = 15;

const MetadataSchema = v.object({
  /** Since when the message waits, in milliseconds. */
  since: v.number(),
  /** How many records the message holds. Reports are no records. */
  records: v.number(),
});

/** One held message, as the listing names it. */
export interface HeldEntry {
  key: string;
  since: number;
  records: number;
}

function prefix(runtime: Pick<Runtime, "config">): string {
  return `${runtime.config.app}:held:`;
}

/**
 * How many records a message holds: a consent, a merge, or each event of a batch. Findings,
 * drift and Content-Security-Policy reports are held and retried as well, but are no records.
 */
export function recordsIn(message: OutboxMessage): number {
  if (message.kind === "consent" || message.kind === "merge") return 1;
  return message.kind === "events" ? message.events.length : 0;
}

/** Keeps a message that ran out of retries. `since` is when it was first handed to the outbox. */
export async function hold(runtime: Runtime, message: OutboxMessage, since: number): Promise<void> {
  const at = String(Math.max(0, Math.floor(since))).padStart(TIME_DIGITS, "0");
  await runtime.env.HELD.put(
    `${prefix(runtime)}${at}:${crypto.randomUUID()}`,
    JSON.stringify(message),
    {
      metadata: { since, records: recordsIn(message) },
    },
  );
}

/** Lists the held messages, oldest first; at most `limit` of them. */
export async function listHeld(runtime: Runtime, limit = Infinity): Promise<HeldEntry[]> {
  const entries: HeldEntry[] = [];
  let cursor: string | undefined;
  while (entries.length < limit) {
    const listed = await runtime.env.HELD.list({
      prefix: prefix(runtime),
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const key of listed.keys) {
      const metadata = v.safeParse(MetadataSchema, key.metadata);
      entries.push({
        key: key.name,
        since: metadata.success ? metadata.output.since : 0,
        // A message whose metadata cannot be read counts as one record: it is not left out.
        records: metadata.success ? metadata.output.records : 1,
      });
    }
    if (listed.list_complete) break;
    cursor = listed.cursor;
  }
  return entries.slice(0, limit);
}

/** What waits now: the number of held records and since when the oldest of them waits. */
export async function waitingNow(runtime: Runtime): Promise<WaitingReport> {
  const records = (await listHeld(runtime)).filter((entry) => entry.records > 0);
  const waiting = records.reduce((sum, entry) => sum + entry.records, 0);
  const oldest = records.reduce((least, entry) => Math.min(least, entry.since), Infinity);
  return {
    waiting,
    since: waiting === 0 ? null : toTimestamp(oldest),
    reportedAt: toTimestamp(runtime.now),
  };
}

/**
 * Tells core how many records wait (`POST /v1/apps/{app}/waiting`). The report names no party and
 * no record. A failure is logged: the next run reports again.
 */
export async function reportWaiting(runtime: Runtime): Promise<void> {
  try {
    const report = await waitingNow(runtime);
    const path = buildPath(ROUTES.waiting, { app: runtime.config.app });
    const response = await callCore(runtime, "POST", path, report);
    if (!response.ok) log("waiting_not_reported", { code: `status_${response.status}` });
  } catch (error) {
    log("waiting_not_reported", { code: errorCode(error) });
  }
}

function parseMessage(text: string | null): OutboxMessage | undefined {
  try {
    const value: unknown = JSON.parse(text ?? "");
    return typeof value === "object" && value !== null && "kind" in value
      ? (value as OutboxMessage)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Offers the held messages to core again, oldest first. One core takes, or refuses for good, is
 * removed; a refused record's state is dropped as for any refusal (queue.ts). One core cannot
 * take now stays, and the run ends there: core is asked again at the next run.
 */
export async function retryHeld(runtime: Runtime): Promise<void> {
  const entries = await listHeld(runtime, HELD_PER_RUN);
  for (let at = 0; at < entries.length; at += HELD_CHUNK) {
    const chunk = entries.slice(at, at + HELD_CHUNK);
    const read = await Promise.all(
      chunk.map(async (entry) => ({
        entry,
        message: parseMessage(await runtime.env.HELD.get(entry.key)),
      })),
    );
    // A value that cannot be read is not thrown away. It is logged, and it keeps counting.
    for (const { message } of read) if (!message) log("held_unreadable", { code: "invalid" });
    const readable = read.flatMap(({ entry, message }) => (message ? [{ entry, message }] : []));
    const outcomes = await deliver(
      runtime,
      readable.map(({ message }) => message),
    );
    let waiting = false;
    for (const [index, { entry, message }] of readable.entries()) {
      const outcome = outcomes[index];
      if (outcome === "retry") {
        waiting = true;
        continue;
      }
      if (outcome === "dropped") log("outbox_dropped", { kind: message.kind });
      await runtime.env.HELD.delete(entry.key);
    }
    if (waiting) return;
  }
}

/** The scheduled run: offers what waits to core, then reports what still waits. */
export async function runScheduled(runtime: Runtime): Promise<void> {
  try {
    await retryHeld(runtime);
  } catch (error) {
    log("held_not_retried", { code: errorCode(error) });
  }
  await reportWaiting(runtime);
}

/**
 * How a dead-letter queue is told from the outbox: by the end of its name. `wrangler.jsonc`
 * names the two queues; a deployment that renames them keeps this ending.
 */
export const DEAD_LETTER_SUFFIX = "-dlq";

/** How long a dead letter that could not be stored waits before it is offered again. */
const HOLD_RETRY_SECONDS = 60;

/**
 * Handles one batch of the dead-letter queue (protocol §11, "Waiting records"): every message is
 * kept in durable storage, and only then acknowledged. Core is told how many records wait.
 */
export async function consumeDeadLetters(
  batch: MessageBatch<OutboxMessage>,
  runtime: Runtime,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      await hold(runtime, message.body, message.timestamp.getTime());
      message.ack();
    } catch (error) {
      log("dead_letter_not_held", { code: errorCode(error) });
      message.retry({ delaySeconds: HOLD_RETRY_SECONDS });
    }
  }
  await reportWaiting(runtime);
}
