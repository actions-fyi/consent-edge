/**
 * The endpoints the app implements for core (protocol §10), as one mountable handler:
 * `POST /export`, `POST /erase`, `GET /requests/{id}`, `POST /webhooks` and
 * `GET /.well-known/jwks.json`.
 */
import {
  APP_ROUTES,
  EraseRequestSchema,
  ExportRequestSchema,
  subjectApp,
  subjectKind,
  type RequestAcceptedResponse,
  type RequestKind,
} from "@consentedge/schema";
import * as v from "valibot";
import type { Context } from "./context.ts";
import { appJwks } from "./identity.ts";
import { openRequest, processRequest, requestStatus, type IncomingRequest } from "./requests.ts";
import { jsonResponse, problemResponse, PROTOCOL_HEADERS } from "./responses.ts";
import { RequestRejectedError, verifyCoreRequest } from "./verify.ts";
import { handleWebhook, type Deferrer } from "./webhook.ts";

/** Options of the handler. */
export interface HandlerOptions {
  /**
   * The path under which the app mounts the handler, e.g. `/consentedge`. It is the path part of
   * the base URL the app declares to core. Defaults to the root.
   */
  basePath?: string;
}

/** A fetch-style handler. Pass the `ExecutionContext` so that long work can outlive the response. */
export type AppHandler = (request: Request, deferrer?: Deferrer) => Promise<Response>;

function parseBody<S extends v.GenericSchema>(schema: S, body: string): v.InferOutput<S> | null {
  try {
    const parsed = v.safeParse(schema, JSON.parse(body));
    return parsed.success ? parsed.output : null;
  } catch {
    return null;
  }
}

async function start(
  ctx: Context,
  kind: RequestKind,
  incoming: IncomingRequest | null,
  deferrer: Deferrer | undefined,
): Promise<Response> {
  if (!incoming) return problemResponse("invalid_request");
  const app = subjectApp(incoming.subject);
  if (subjectKind(incoming.subject) !== "device" && app !== ctx.app) {
    return problemResponse("forbidden");
  }
  if ((await openRequest(ctx, kind, incoming)) === "conflict") return problemResponse("conflict");
  const work = processRequest(ctx, incoming.request);
  if (deferrer) deferrer.waitUntil(work);
  else await work;
  return jsonResponse({ id: incoming.request } satisfies RequestAcceptedResponse, 202);
}

/**
 * Builds the handler for the endpoints the app implements. Every endpoint except the key set
 * requires core's signature; an unsigned, forged or replayed request gets 401 and has no effect.
 *
 * Mount it under the base URL the app declares to core, for example in Hono:
 * `app.all("/consentedge/*", (c) => handler(c.req.raw, c.executionCtx))` with
 * `basePath: "/consentedge"`. The request URL the handler sees must be the URL core called,
 * because the signature covers it.
 */
export function createHandler(ctx: Context, options: HandlerOptions = {}): AppHandler {
  const base = (options.basePath ?? "").replace(/\/+$/, "");
  const requestPrefix = APP_ROUTES.request.path.replace(":id", "");

  return async (request, deferrer) => {
    const { pathname } = new URL(request.url);
    if (base !== "" && pathname !== base && !pathname.startsWith(`${base}/`)) {
      return problemResponse("not_found");
    }
    const path = pathname.slice(base.length) || "/";
    const route = `${request.method} ${path}`;

    if (route === `GET ${APP_ROUTES.jwks.path}`) {
      return jsonResponse(await appJwks(ctx), 200, { "cache-control": "public, max-age=300" });
    }

    const signed =
      route === `POST ${APP_ROUTES.export.path}` ||
      route === `POST ${APP_ROUTES.erase.path}` ||
      route === `POST ${APP_ROUTES.webhook.path}` ||
      (request.method === "GET" && path.startsWith(requestPrefix));
    if (!signed) return problemResponse("not_found");

    let body: string;
    try {
      ({ body } = await verifyCoreRequest(ctx, request));
    } catch (error) {
      if (error instanceof RequestRejectedError) return problemResponse(error.code);
      throw error;
    }

    switch (route) {
      case `POST ${APP_ROUTES.export.path}`:
        return start(ctx, "export", parseBody(ExportRequestSchema, body), deferrer);
      case `POST ${APP_ROUTES.erase.path}`:
        return start(ctx, "erasure", parseBody(EraseRequestSchema, body), deferrer);
      case `POST ${APP_ROUTES.webhook.path}`: {
        const outcome = await handleWebhook(ctx, body, deferrer);
        if (outcome.status === "invalid") return problemResponse("invalid_request");
        return new Response(null, {
          status: outcome.status === "deferred" ? 202 : 204,
          headers: PROTOCOL_HEADERS,
        });
      }
      default: {
        // Request IDs are plain (`A-Z a-z 0-9 _ -`), so the path segment needs no decoding.
        const status = await requestStatus(ctx, path.slice(requestPrefix.length));
        return status ? jsonResponse(status) : problemResponse("not_found");
      }
    }
  };
}
