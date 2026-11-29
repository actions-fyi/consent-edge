/**
 * The two dashboards as static files: the admin dashboard under `/admin/` and the user dashboard
 * under `/user/` (architecture, "Components": "Core serves both dashboards as separate route
 * trees with separate authentication"). Each tree is a self-contained build with its own entry
 * page and its own files; neither holds data. Their APIs are `/admin/api` and `/user/api`.
 */
import { Hono, type Context } from "hono";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";

/** Where the admin dashboard is served. */
export const ADMIN_DASHBOARD = "/admin";
/** Where the user dashboard is served. */
export const USER_DASHBOARD = "/user";

/**
 * The content security policy of both dashboards. Everything comes from core's own origin: no
 * third-party scripts, styles, fonts, images or connections, and no inline script. Style
 * attributes are allowed because the positioning of dialogs sets them.
 */
export const DASHBOARD_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** Headers every dashboard response carries. */
const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy": DASHBOARD_CSP,
  // The user dashboard is opened with a token in the URL fragment; nothing of the URL may leave.
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "cross-origin-opener-policy": "same-origin",
  "permissions-policy": "camera=(), geolocation=(), microphone=(), browsing-topics=()",
};

/** True for the path of a built file (hashed name, cached for good), false for a page. */
function isBuiltFile(path: string, base: string): boolean {
  return path.startsWith(`${base}/assets/`);
}

async function serve(c: Context<CoreEnv>, base: string): Promise<Response> {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    throw new HttpProblem("not_found");
  }
  const url = new URL(c.req.url);
  // An unknown path of the tree's API is an API error, never a page.
  if (url.pathname === `${base}/api` || url.pathname.startsWith(`${base}/api/`)) {
    throw new HttpProblem("not_found");
  }
  const built = isBuiltFile(url.pathname, base);
  // Every path that is not a built file is a view of the single-page app: answer its entry page.
  const target = new URL(built ? url.pathname : `${base}/`, url.origin);
  const found = await c.env.ASSETS.fetch(new Request(target, { method: c.req.method }));
  if (found.status !== 200) throw new HttpProblem("not_found");
  const headers = new Headers(found.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  headers.set(
    "cache-control",
    built ? "public, max-age=31536000, immutable" : "no-cache, must-revalidate",
  );
  return new Response(found.body, { status: 200, headers });
}

/**
 * Serves both dashboards. The admin dashboard answers only on `ADMIN_HOSTNAME` when that is set,
 * like the admin API, so that Cloudflare Access covers all of it; on any other hostname it does
 * not exist.
 */
export function dashboardRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  routes.get(ADMIN_DASHBOARD, (c) => c.redirect(`${ADMIN_DASHBOARD}/`, 308));
  routes.get(USER_DASHBOARD, (c) => c.redirect(`${USER_DASHBOARD}/`, 308));

  routes.all(`${ADMIN_DASHBOARD}/*`, (c) => {
    const { adminHostname } = c.var.config;
    if (adminHostname !== null && new URL(c.req.url).hostname.toLowerCase() !== adminHostname) {
      throw new HttpProblem("not_found");
    }
    return serve(c, ADMIN_DASHBOARD);
  });

  routes.all(`${USER_DASHBOARD}/*`, (c) => serve(c, USER_DASHBOARD));

  return routes;
}
