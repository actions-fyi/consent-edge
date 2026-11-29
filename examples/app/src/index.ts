/**
 * A demo Worker that will integrate the consentedge SDK. Placeholder: one route.
 */
import { protocolVersion } from "@consentedge/sdk";
import { Hono } from "hono";

const app = new Hono<{ Bindings: Env }>();

app.get("/", (c) => c.json({ name: "consentedge-example-app", protocol: protocolVersion }));

export default app;
