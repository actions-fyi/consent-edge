/**
 * The consentedge core Worker. Placeholder: only reports the protocol version.
 *
 * Store access (Drizzle, the D1 binding) is allowed only inside `./store/`; `pnpm lint` checks it.
 */
import { PROTOCOL_HEADER, PROTOCOL_VERSION } from "@consentedge/schema";
import { Hono } from "hono";

const app = new Hono<{ Bindings: Env }>();

app.get("/", (c) => {
  c.header(PROTOCOL_HEADER, String(PROTOCOL_VERSION));
  return c.json({ name: "consentedge-core", protocol: PROTOCOL_VERSION });
});

export default app;
