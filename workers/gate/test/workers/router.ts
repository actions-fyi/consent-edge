/**
 * The network of the workerd tests: every request the middleware sends out arrives here and is
 * handed to the double of core or to the test origin, by host. Anything else does not exist.
 */
interface RouterEnv {
  CORE: Fetcher;
  ORIGIN: Fetcher;
}

export default {
  async fetch(request: Request, env: RouterEnv): Promise<Response> {
    const { hostname } = new URL(request.url);
    if (hostname === "core.test") return env.CORE.fetch(request);
    if (hostname === "origin.test") return env.ORIGIN.fetch(request);
    return new Response("no route", { status: 502 });
  },
};
