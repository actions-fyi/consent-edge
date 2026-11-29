/**
 * The entitlement endpoints (protocol §8), for app servers.
 */
import {
  EntitlementsQuerySchema,
  ROUTES,
  signEntitlementToken,
  toTimestamp,
} from "@consentedge/schema";
import type {
  EntitlementsQuery,
  EntitlementsResponse,
  EntitlementTokenResponse,
} from "@consentedge/schema";
import { Hono, type Context } from "hono";
import { requireApp } from "../auth/app-token.ts";
import { signingKey } from "../auth/signing-key.ts";
import type { CoreEnv } from "../env.ts";
import { evaluate, loadEntitlementState } from "../entitlements/evaluate.ts";
import { parseInput } from "../http/validate.ts";
import { assertOwnSubject } from "./sync.ts";

async function decide(
  c: Context<CoreEnv>,
): Promise<{ query: EntitlementsQuery; response: EntitlementsResponse }> {
  const app = c.var.caller.app.id;
  const query = parseInput(EntitlementsQuerySchema, c.req.query(), "query");
  assertOwnSubject(app, query.subject);
  if (query.org !== undefined) assertOwnSubject(app, query.org);
  const state = await loadEntitlementState(c.var.store, app, query);
  return { query, response: evaluate(query, state, c.var.deps.now()) };
}

/** Entitlement decisions, plain and as a token signed by core. */
export function entitlementRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();
  routes.use("/v1/entitlements/*", requireApp());
  routes.use("/v1/entitlements", requireApp());

  routes.get(ROUTES.entitlements.path, async (c) => c.json((await decide(c)).response));

  routes.get(ROUTES.entitlementsToken.path, async (c) => {
    const { query, response } = await decide(c);
    const { config } = c.var;
    const key = await signingKey(c.env);
    const iat = Math.floor(c.var.deps.now() / 1000);
    const exp = iat + config.entitlementTokenTtlSec;
    const token = await signEntitlementToken(
      {
        iss: config.origin,
        aud: c.var.caller.app.id,
        sub: query.subject,
        ...(query.org === undefined ? {} : { org: query.org }),
        ent: response.decisions
          .filter((decision) => decision.entitled)
          .map((decision) => decision.purpose),
        ...(response.manifest === null ? {} : { manifest: response.manifest }),
        iat,
        exp,
      },
      key,
    );
    const body: EntitlementTokenResponse = { token, expiresAt: toTimestamp(exp * 1000) };
    c.header("cache-control", "no-store");
    return c.json(body);
  });

  return routes;
}
