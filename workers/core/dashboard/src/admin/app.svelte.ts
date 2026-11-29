/**
 * What the views of the admin dashboard share: the API, the router and the setup status. The
 * dashboard holds no records and no credentials of its own. Behind Cloudflare Access the sign-in
 * travels with every request by itself; with an OpenID Connect sign-in the ID token arrives once
 * in the URL fragment (`#id_token=…`) and is kept in memory until the page is closed.
 */
import { takeFragmentToken } from "../shared/lib/fragment.ts";
import { resource } from "../shared/lib/resource.svelte.ts";
import { createRouter } from "../shared/lib/router.svelte.ts";
import { connect } from "./api.ts";

/** Where the admin dashboard is served. */
export const BASE = "/admin";

const idToken = takeFragmentToken("id_token", window);

/** The admin API. */
export const api = connect(() => (idToken === null ? {} : { authorization: `Bearer ${idToken}` }));

/** The router of the admin dashboard. */
export const router = createRouter(BASE);

/** The setup status: the banner, the identity shown, and who may approve. */
export const setup = resource(() => api.setup());
