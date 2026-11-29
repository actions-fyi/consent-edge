/**
 * `GET /.well-known/jwks.json`: core's public keys (protocol §1, §9).
 */
import { ROUTES } from "@consentedge/schema";
import { Hono } from "hono";
import { publicKeys } from "../auth/signing-key.ts";
import type { CoreEnv } from "../env.ts";

/** Routes that publish core's keys. No authentication, no store. */
export function wellKnownRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();
  routes.get(ROUTES.jwks.path, async (c) => {
    c.header("cache-control", "public, max-age=300");
    return c.json({ keys: await publicKeys(c.env) });
  });
  return routes;
}
