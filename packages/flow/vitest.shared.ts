import { cloudflareTest } from "@cloudflare/vitest-plugin";

const EMAIL = /^[^@\s]+@[^@\s]+$/;

/**
 * The local handlers the example Worker's outbound requests reach in tests. Everything else
 * fails.
 *
 * - `GET https://edition.test/current` answers with the current edition.
 * - `POST https://mailer.test/send` accepts a well-formed draft with 202 and refuses anything
 *   else with 400, so a delivered job proves that the outbound request carried the raw draft.
 */
async function outbound(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "GET" && url.href === "https://edition.test/current") {
    return Response.json({ title: "Issue 42" });
  }
  if (request.method === "POST" && url.href === "https://mailer.test/send") {
    const draft = (await request.json()) as { to?: unknown; subject?: unknown };
    const ok =
      typeof draft.to === "string" && EMAIL.test(draft.to) && draft.subject === "Neu: Issue 42";
    return new Response(null, { status: ok ? 202 : 400 });
  }
  return new Response("no route", { status: 502 });
}

/** Tests run inside workerd against real local D1, KV and queues. No fakes for bindings. */
export function flowTestPlugin(
  bindings: Record<string, string> = {},
  configPath = "./example/wrangler.jsonc",
): ReturnType<typeof cloudflareTest> {
  return cloudflareTest({
    wrangler: { configPath },
    miniflare: { bindings, outboundService: outbound },
  });
}
