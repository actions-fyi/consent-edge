import { seed } from "./site.ts";

/** Runs once, after the web server is up and before the first test. */
export default async function setup(): Promise<void> {
  await seed();
}
