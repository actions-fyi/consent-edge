/**
 * The dependencies core uses when none are injected: the platform's `fetch` and clock.
 */
import type { Deps } from "./env.ts";

/** The dependencies core uses when none are injected: the platform's `fetch` and clock. */
export function defaultDeps(): Deps {
  return {
    // Key sets are small and public: redirects are not followed (a 3xx counts as a failure), and
    // the app gets five seconds to answer.
    fetch: (url, init) =>
      fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(5000) }),
    now: () => Date.now(),
    // Calls to an app get ten seconds and are not redirected either.
    send: (request) => fetch(request, { redirect: "manual", signal: AbortSignal.timeout(10_000) }),
  };
}
