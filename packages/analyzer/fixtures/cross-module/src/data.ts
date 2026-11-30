/** Reads the store and hands the row on to another module. */
import { pick } from "./pick.ts";
import { users } from "./stores.ts";

export async function load(id: unknown) {
  return pick(await users.first(["email"], { id }));
}
