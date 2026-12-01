/**
 * The ways a value travels that are not a plain assignment: through a setter, as the value a
 * promise rejects with, to a router's error handler, and through declaration code whose marker
 * was kept in a variable first.
 */
import {
  declaration,
  readBody,
  readParam,
  readQuery,
  respond,
  withConsentedge,
} from "@consentedge/sdk";
import { Hono } from "hono";
import { Profile, type Editable } from "./profile.ts";

/** The marker is made once and applied to several functions. */
const forNewsletter = declaration("newsletter");

export const normalise = forNewsletter((day: string | null) => String(day).toLowerCase());

/** Declaration code that fails with its input: the rejection carries the value. */
export const check = forNewsletter(async (day: string | null) => {
  if (day !== "mon") throw new Error(`No newsletter on ${String(day)}`);
  return day;
});

export const app = new Hono();

/** Setters: assigned through the class, through its interface, and by Object.assign. */
app.post("/profile/:id", async (c) => {
  const id = readParam("account", "id", c.req.param("id"));
  const profile = new Profile();
  const editable: Editable = profile;
  editable.email = readBody("account", { email: "string" });
  Object.assign(profile, { day: await normalise(readQuery("newsletter", "day")) });
  await profile.save(id);
  return respond({ saved: true });
});

/** The value a promise rejects with goes to the handler given to `catch`. */
app.get("/check", async () => {
  const answer = await check(readQuery("newsletter", "day")).catch(
    (error: unknown) => new Response(String(error), { status: 422 }),
  );
  return answer instanceof Response ? answer : respond(answer);
});

/** What this route throws is not caught here: it goes to the router's error handler. */
app.get("/strict", async () => respond(await check(readQuery("newsletter", "day"))));

app.onError((error, c) => c.json({ message: String(error) }, 500));

export default withConsentedge(() => ({}), {
  fetch: (request: Request, env: unknown, ctx: unknown) => app.fetch(request, env, ctx),
});
