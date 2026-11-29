/**
 * The migration lock (architecture, "Storage": "Durable Objects: migration lock").
 *
 * One Durable Object instance exists for the name `schema`, so every isolate that finds the schema
 * outdated ends up here. A Durable Object can interleave calls while it waits for I/O, and D1 is
 * I/O, so the object keeps the running migration as a promise: callers that arrive meanwhile wait
 * for that run instead of starting another.
 */
import { DurableObject } from "cloudflare:workers";
import { applyPending } from "./migrate.ts";

/** Serialises schema migration across isolates. */
export class MigrationLock extends DurableObject<Pick<Env, "DB">> {
  /** Calls received and migration runs started since the object was loaded. For tests. */
  calls = 0;
  runs = 0;
  #running: Promise<string[]> | undefined;

  /** Applies pending migrations, or joins the run in progress. Returns the tags that run applied. */
  migrate(): Promise<string[]> {
    this.calls += 1;
    if (!this.#running) {
      this.runs += 1;
      this.#running = applyPending(this.env.DB).finally(() => {
        this.#running = undefined;
      });
    }
    return this.#running;
  }
}
