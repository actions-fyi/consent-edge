/** The handlers, apart from the routers that register them. */
import { load } from "./data.ts";
import { readCookie, readParam, respond } from "./sdk.ts";

interface Context {
  req: { param(name: string): string };
}

export async function show(c: Context) {
  const id = readParam("account", "id", c.req.param("id"));
  return respond(await load(id));
}

export async function session(_c: Context, next: () => Promise<void>) {
  readCookie("account", "session");
  await next();
}
