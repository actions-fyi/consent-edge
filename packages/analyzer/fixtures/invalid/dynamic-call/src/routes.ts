/** The clean routes, with the step chosen at run time: the call cannot be followed and has no label. */
import { combine, field, readBody, readCookie, readParam, respond } from "@consentedge/sdk";
import { Hono } from "hono";
import { compose } from "./newsletter.ts";
import { editions, jobs, users } from "./stores.ts";
import { recordView } from "./tracking.ts";

const SignupSchema = { id: "string", email: "string" };

const composers: Record<string, typeof compose> = { plain: compose, sunday: compose };

export const app = new Hono();

app.post("/signup", async () => {
  const body = await readBody("account", SignupSchema);
  const id = field(body, "id");
  await users.insert({ id, email: field(body, "email"), created_at: Date.now() });
  return respond(combine({ id }));
});

app.get("/users/:id", async (c) => {
  const id = readParam("account", "id", c.req.param("id"));
  const row = await users.first(["id", "email"], { id });
  return respond(row);
});

app.post("/newsletter/:id", async (c) => {
  const id = readParam("account", "id", c.req.param("id"));
  const user = await users.first(["email"], { id });
  const edition = await editions.get("latest");
  const kind = new Date().getDay() === 0 ? "sunday" : "plain";
  const draft = await composers[kind](user, edition);
  await jobs.send(draft);
  return respond({ queued: true });
});

app.get("/", async (c) => {
  const visitor = readCookie("performance-tracking", "_perf_id");
  await recordView(visitor, "/");
  return c.html("<h1>Fixture</h1>");
});
