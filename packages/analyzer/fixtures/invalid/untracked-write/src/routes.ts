/**
 * The clean routes, with a value written into an object that was handed on before: the analysis
 * cannot find it again through the other name, so it is a problem and not left out.
 */
import { combine, field, readBody, readCookie, readParam, respond } from "@consentedge/sdk";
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

/** Kept by a library the analysis does not see into. */
const seen: { latest?: unknown }[] = [];

app.get("/users/:id", async (c) => {
  const id = readParam("account", "id", c.req.param("id"));
  const row = await users.first(["id", "email"], { id });
  const note = structuredClone({}) as { latest?: unknown };
  seen.push(note);
  note.latest = row;
  return respond(row);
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
