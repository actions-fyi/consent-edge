/**
 * The publish lock (architecture, "Storage": "Durable Objects: migration lock, publish lock").
 *
 * Publication reads the published state of a document and of the app's manifest and then writes
 * what follows from it. Two runs at once could give two versions the same "next" revision or
 * bring manifests into force in the wrong order. One Durable Object instance exists for the name
 * `publish`; it runs one publication at a time and makes later callers wait for their own run.
 */
import { DurableObject } from "cloudflare:workers";
import type { Hash } from "@consentedge/schema";
import { ensureSchema, openStore } from "../store/index.ts";
import { publishDue } from "./lifecycle.ts";

/** Serialises the publication of policy versions across isolates. */
export class PublishLock extends DurableObject<Env> {
  #tail: Promise<unknown> = Promise.resolve();

  /**
   * Publishes the approved versions that are due at `now` (milliseconds since the epoch) and
   * returns their IDs. Calls are run one after the other.
   */
  publish(now: number): Promise<Hash[]> {
    const run = this.#tail.then(async () => {
      await ensureSchema(this.env);
      const published = await publishDue(openStore(this.env), this.env.WEBHOOK_QUEUE, now);
      return published.map((row) => row.id);
    });
    this.#tail = run.catch(() => undefined);
    return run;
  }
}

/** Publishes what is due, behind the lock. Returns the IDs of the versions published. */
export function publishBehindLock(
  env: { PUBLISH_LOCK: DurableObjectNamespace<PublishLock> },
  now: number,
): Promise<Hash[]> {
  const lock = env.PUBLISH_LOCK.get(env.PUBLISH_LOCK.idFromName("publish"));
  return lock.publish(now);
}
