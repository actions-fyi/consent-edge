/** The entry: a router with a middleware and a mounted router. */
import { withConsentedge } from "@consentedge/sdk";
import { Hono } from "hono";
import { accounts } from "./accounts.ts";
import { session } from "./handlers.ts";
import { users } from "./stores.ts";

const app = new Hono();

app.use("/api/*", session);
app.route("/api/accounts", accounts);
app.get("/about", (c) => c.text("About"));

export default withConsentedge(() => ({ stores: [users] }), {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
});
