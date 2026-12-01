/**
 * The example shop: a small Worker integrated with the consentedge SDK. It stands behind the
 * middleware, which serves the consent page and decides every request before it gets here.
 */
import { withConsentedge } from "@consentedge/sdk";
import { build } from "./consentedge.build.ts";
import { features } from "./features.ts";
import { app } from "./routes.ts";
import { organisationOf, readSession } from "./session.ts";
import { stores } from "./stores.ts";

export default withConsentedge<Env>(
  (env) => ({
    build,
    db: env.DB,
    coreUrl: env.CORE_URL,
    signingKey: env.SIGNING_KEY,
    siteOrigin: env.SITE_ORIGIN,
    // The session, and the customer number it leads to, are kept for the account.
    identity: "account",
    session: (request) => readSession(env.DB, request),
    organisationOf: (user) => organisationOf(env.DB, user),
    features,
    stores,
    // The mailer and the parcel service of the example do not exist. Requests to them end
    // here; a real app leaves this option out.
    outboundFetch: () => Promise.resolve(new Response(null, { status: 202 })),
    // The middleware's public keys, when the Worker cannot read them from its own site.
    ...(env.GATE_KEYS ? { gateKeys: env.GATE_KEYS } : {}),
  }),
  {
    fetch: (request, env, ctx) => app.fetch(request, env, ctx),
    // Nothing of the shop's own: the SDK's maintenance runs on every scheduled event.
    scheduled: () => undefined,
  },
);
