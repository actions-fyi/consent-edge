/**
 * What every part of one invocation shares: the bindings, the configuration, the keys, the time,
 * and a way to do work after the response.
 */
import type { Config } from "./config.ts";
import type { GateKeys } from "./keys.ts";

/** The shared state of one invocation. */
export interface Runtime {
  env: Env;
  config: Config;
  keys: GateKeys;
  /** The time of the invocation, in milliseconds. Every decision of a request uses the same. */
  now: number;
  /** Runs work after the response. No page view waits for it. */
  waitUntil(promise: Promise<unknown>): void;
}
