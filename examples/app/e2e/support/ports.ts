/**
 * Where the end-to-end environment listens. The defaults are 8795 to 8799; each can be moved
 * with an environment variable.
 */
import { tmpdir } from "node:os";
import { join } from "node:path";

export const CORE_PORT = Number(process.env["E2E_CORE_PORT"] ?? 8795);
export const IDP_PORT = Number(process.env["E2E_IDP_PORT"] ?? 8796);
export const SITE_PORT = Number(process.env["E2E_SITE_PORT"] ?? 8797);
export const APP_PORT = Number(process.env["E2E_APP_PORT"] ?? 8798);
/** Where core itself listens. Everyone reaches it through `CORE_PORT` (see switch.ts). */
export const CORE_INNER_PORT = Number(process.env["E2E_CORE_INNER_PORT"] ?? 8799);

/** Core: the protocol endpoints, the admin dashboard and the privacy portal. */
export const CORE_ORIGIN = `http://localhost:${CORE_PORT}`;
/** Core behind the switch. Only the stand-in for its cron trigger talks to it directly. */
export const CORE_INNER_ORIGIN = `http://localhost:${CORE_INNER_PORT}`;
/** The admin sign-in: stands in for Cloudflare Access. */
export const IDP_ORIGIN = `http://localhost:${IDP_PORT}`;
/** The site, as the browser reaches it: the middleware. */
export const SITE_ORIGIN = `http://localhost:${SITE_PORT}`;
/** The example app behind the middleware. The browser never talks to it. */
export const APP_ORIGIN = `http://localhost:${APP_PORT}`;

/** The audience the admin sign-in issues tokens for. */
export const ADMIN_AUDIENCE = "e2e-admin";

/**
 * The directory of one run: the working copy of the app, the state of the three Workers and
 * their secrets. The server makes it; the tests find the working copy in it.
 */
export const RUN_DIR = join(tmpdir(), `consentedge-example-e2e-${SITE_PORT}`);
