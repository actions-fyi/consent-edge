/**
 * `withConsentedge`: the one wrapper around a Worker's handlers.
 */
import {
  formatProcessed,
  IDENTITY_HEADER,
  IDENTITY_NONE,
  PROCESSED_HEADER,
} from "@consentedge/schema";
import { ownResponse, problemResponse } from "./endpoints.ts";
import { InputError } from "./errors.ts";
import { createInstance, type Instance } from "./instance.ts";
import { runMaintenance } from "./maintenance.ts";
import type { Options } from "./options.ts";
import { assertionFor, baseScope, openRequestScope } from "./party.ts";
import { runInScope, type Scope } from "./scope.ts";

/** The handlers of a Worker that the SDK wraps. */
export interface Handlers<E> {
  fetch?: (request: Request, env: E, ctx: ExecutionContext) => Response | Promise<Response>;
  queue?: (batch: MessageBatch, env: E, ctx: ExecutionContext) => void | Promise<void>;
  scheduled?: (
    controller: ScheduledController,
    env: E,
    ctx: ExecutionContext,
  ) => void | Promise<void>;
}

/** @internal Under this key the wrapped handlers give their instance for an `env`, for tests. */
export const INSTANCE: unique symbol = Symbol("consentedge.instance");

/** What `withConsentedge` returns: the three handlers of a Worker. */
export type Wrapped<E> = Required<Handlers<E>> & {
  /** @internal */
  readonly [INSTANCE]: (env: E) => Instance;
};

/**
 * Adds what the middleware reads to a response (protocol §12): the declarations the request
 * actually processed, and, when the app's session is news to the middleware, who is signed in.
 */
async function finish(scope: Scope, response: Response): Promise<Response> {
  // A WebSocket upgrade cannot be rebuilt, and nothing reads its headers.
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  headers.set(PROCESSED_HEADER, formatProcessed(scope.processed));
  if (scope.identity.changed) {
    const { session } = scope.identity;
    headers.set(IDENTITY_HEADER, session ? await assertionFor(scope.inst, session) : IDENTITY_NONE);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Wraps the handlers of a Worker. `setup` gives the SDK's options from the Worker's `env`; it is
 * called once per isolate.
 *
 * ```ts
 * export default withConsentedge<Env>(
 *   (env) => ({ build, db: env.DB, coreUrl: env.CORE_URL, signingKey: env.SIGNING_KEY,
 *               siteOrigin: env.SITE_ORIGIN, session: readSession, stores: [users, jobs] }),
 *   { fetch: (request, env, ctx) => app.fetch(request, env, ctx), queue: consume },
 * );
 * ```
 *
 * For every request the wrapper
 *
 * 1. answers the SDK's own paths (the well-known paths, the key set, the endpoints for core);
 * 2. sets the party once, from the middleware's consent header and the app's session, and
 *    carries it through the request;
 * 3. runs the app's handler;
 * 4. states on the response which declarations the request processed
 *    (`Consentedge-Processed`), and who is signed in when that is news to the middleware
 *    (`Consentedge-Identity`).
 *
 * An `InputError` the handler lets pass becomes a 400 problem. A queue batch and a scheduled
 * event run without a party; `queue.receive` and `asParty` set one. On a scheduled event the
 * SDK's maintenance runs as well, unless `maintainOnSchedule` is `false`.
 */
export function withConsentedge<E = unknown>(
  setup: (env: E) => Options,
  handlers: Handlers<E>,
): Wrapped<E> {
  // One instance per `env` object, which is one per isolate.
  const instances = new WeakMap<object, Instance>();
  const instanceFor = (_setup: typeof setup, env: E): Instance => {
    const key = env as object;
    let inst = instances.get(key);
    if (!inst) {
      inst = createInstance(setup(env), key);
      instances.set(key, inst);
    }
    return inst;
  };
  return {
    [INSTANCE]: (env) => instanceFor(setup, env),
    async fetch(request, env, ctx) {
      const inst = instanceFor(setup, env);
      const defer = (work: Promise<unknown>): void => ctx.waitUntil(work);
      const own = await ownResponse(inst, request, defer);
      if (own) return own;
      const { fetch: handler } = handlers;
      if (!handler) return problemResponse("not_found");
      const scope = await openRequestScope(inst, request, defer);
      let response: Response;
      try {
        response = await runInScope(scope, () => handler(request, env, ctx));
      } catch (error) {
        if (!(error instanceof InputError)) throw error;
        response = problemResponse("invalid_request", { issues: error.issues });
      }
      return finish(scope, response);
    },
    async queue(batch, env, ctx) {
      const inst = instanceFor(setup, env);
      const scope = baseScope(inst, (work) => ctx.waitUntil(work));
      await runInScope(scope, () => handlers.queue?.(batch, env, ctx));
    },
    async scheduled(controller, env, ctx) {
      const inst = instanceFor(setup, env);
      if (inst.options.maintainOnSchedule !== false) ctx.waitUntil(runMaintenance(inst));
      const scope = baseScope(inst, (work) => ctx.waitUntil(work));
      await runInScope(scope, () => handlers.scheduled?.(controller, env, ctx));
    },
  };
}
