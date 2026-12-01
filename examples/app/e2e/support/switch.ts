/**
 * The network between core and everyone who talks to it, in the end-to-end environment: a
 * forwarding HTTP server on core's public port. Core itself listens on another port and is the
 * real thing. A test can cut the line with it, to see what the middleware and the app do while
 * core cannot be reached, and put it back.
 *
 * | Mode         | What a request to core gets                                              |
 * | ------------ | ------------------------------------------------------------------------ |
 * | `up`         | Core's answer                                                            |
 * | `down`       | Nothing: the connection is closed                                        |
 * | `no-records` | Core's answer for reads and for the waiting report; 503 for other writes |
 *
 * `no-records` is a core that answers again but cannot take records yet. The admin API is
 * always let through in that mode: the tests look at core with it.
 */
import { createServer, request as send, type Server } from "node:http";
import { buildPath, ROUTES } from "@consentedge/schema";

/** What the line to core does. */
export type CoreMode = "up" | "down" | "no-records";
const MODES: readonly CoreMode[] = ["up", "down", "no-records"];

/** The path the mode is set on: `POST <core>/__e2e/core?mode=…`. Never forwarded. */
export const SWITCH_PATH = "/__e2e/core";

const READS = new Set(["GET", "HEAD", "OPTIONS"]);

function refusedIn(mode: CoreMode, method: string, path: string, app: string): boolean {
  if (mode !== "no-records" || READS.has(method) || path.startsWith("/admin/")) return false;
  return path !== buildPath(ROUTES.waiting, { app });
}

/**
 * Starts the forwarding server on `port`, in front of core on `target` (a port of this
 * machine). `app` is the slug whose waiting report passes in the mode `no-records`.
 */
export async function startSwitch(port: number, target: number, app: string): Promise<Server> {
  let mode: CoreMode = "up";
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://switch.invalid");
    if (url.pathname === SWITCH_PATH) {
      const wanted = MODES.find((known) => known === url.searchParams.get("mode"));
      if (request.method !== "POST" || wanted === undefined) {
        response.writeHead(400).end();
        return;
      }
      mode = wanted;
      response.writeHead(204).end();
      return;
    }
    if (mode === "down") {
      request.socket.destroy();
      return;
    }
    if (refusedIn(mode, request.method ?? "GET", url.pathname, app)) {
      request.resume();
      response.writeHead(503, { "content-type": "text/plain" }).end("core takes no records");
      return;
    }
    const forwarded = send(
      {
        host: "127.0.0.1",
        port: target,
        method: request.method,
        path: request.url,
        headers: request.headers,
      },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    );
    forwarded.on("error", () => {
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    });
    request.pipe(forwarded);
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return server;
}
