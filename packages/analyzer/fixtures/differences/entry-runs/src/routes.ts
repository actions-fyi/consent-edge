/**
 * The clean routes, with a route whose handler runs code tied to a declaration that no input
 * leads into: the entry names what it runs, so the route map lists the declaration for the route.
 */
import {
  combine,
  declaration,
  field,
  readBody,
  readCookie,
  readParam,
  respond,
} from "@consentedge/sdk";
import { Hono } from "hono";
import { compose } from "./newsletter.ts";
import { editions, jobs, users } from "./stores.ts";
import { recordView } from "./tracking.ts";

const SignupSchema = { id: "string", email: "string" };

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

const publish = declaration("catalogue")(async () => {
  await editions.put("latest", "The edition of this week");
});

app.post("/editions", async () => {
  await publish();
  return respond({ published: true });
});

app.post("/newsletter/:id", async (c) => {
  const id = readParam("account", "id", c.req.param("id"));
  const user = await users.first(["email"], { id });
  const edition = await editions.get("latest");
  const draft = await compose(user, edition);
  await jobs.send(draft);
  return respond({ queued: true });
});

app.get("/", async (c) => {
  const visitor = readCookie("performance-tracking", "_perf_id");
  await recordView(visitor, "/");
  return c.html("<h1>Fixture</h1>");
});
