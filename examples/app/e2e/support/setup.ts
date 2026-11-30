import { APP_ORIGIN, CORE_ORIGIN } from "./ports.ts";

const WAIT_MS = 120_000;
const EVERY_MS = 500;

async function answers(url: string): Promise<boolean> {
  try {
    return (await fetch(url)).ok;
  } catch {
    return false;
  }
}

/**
 * Runs once, after the middleware answers and before the first test: waits until core and the
 * app answer as well. Playwright itself waits for one URL only.
 */
export default async function setup(): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  for (const url of [
    `${CORE_ORIGIN}/.well-known/jwks.json`,
    `${APP_ORIGIN}/.well-known/jwks.json`,
  ]) {
    while (!(await answers(url))) {
      if (Date.now() > deadline) throw new Error(`${url} does not answer`);
      await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
    }
  }
}
