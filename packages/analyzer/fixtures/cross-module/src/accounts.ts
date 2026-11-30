/** A router of its own, mounted by the app under a prefix. */
import { Hono } from "hono";
import { show } from "./handlers.ts";

export const accounts = new Hono();

accounts.get("/:id", show);
accounts.get("/:id/copy/:format?", show);
