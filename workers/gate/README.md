# @consentedge/gate

The middleware (protocol §12): a Cloudflare Worker on a site's routes, in the deployer's account,
in front of any origin. It serves the consent. Nothing else can.

It imports every protocol type, name, route, hash and decision from `@consentedge/schema`. What
is in this package is the plumbing around those decisions, the pages and the two browser scripts.

## What it does

On a request:

1. Answers its own paths under `/.well-known/consentedge/` and never forwards them. The three
   documents the app serves under the same prefix (`PRIVACY.md`, `routes.json`, `identity`) are
   passed through.
2. Resolves the jurisdiction from Cloudflare's location data (`request.cf.country`,
   `request.cf.regionCode`) and reads the Global Privacy Control signal.
3. Establishes the party: the visitor cookie, or the app's identity assertion (identity cookie,
   else the app's identity path, asked at most once in five minutes).
4. Loads the policy in force (from core) and the route map (from the app), both cached.
5. Decides the declarations of the requested route. API request without consent: a
   `consent_required` problem. Web page: a redirect to the consent page. A declaration no
   approved version offers: a `declaration_not_offered` problem, or the page with a warning.
6. Forwards with the signed `Consentedge-Consent` header, without the cookies the party may not
   send and without the middleware's own cookies.

On the response:

1. Removes `Consentedge-Identity` and `Consentedge-Processed`, keeps the identity, and compares
   the processed declarations with the route map. Mismatches are drift reports.
2. Filters `Set-Cookie`, and expires cookies a withdrawal covers.
3. For HTML: removes script tags no entitled declaration permits (HTMLRewriter), puts the nonce
   on the ones it keeps, sends the Content-Security-Policy, injects `gate.js` first in the page,
   and adds a footer with the permanent links to the policy and the privacy portal.
4. After the response: sends findings, drift, Content-Security-Policy reports and records to the
   outbox queue. The queue consumer posts them to core in batches.

No page view waits for core. The one exception is a document that was never fetched: then the
request waits up to 2.5 seconds (`BOOTSTRAP_TIMEOUT_MS`), and decides without a policy if core
does not answer. Without a policy nothing optional is offered or entitled.

## Paths it serves

| Path (under `/.well-known/consentedge/`) | Content                                                            |
| ---------------------------------------- | ------------------------------------------------------------------ |
| `consent`                                | `GET`: the consent page. `POST`: the choice with the interaction   |
| `policy`                                 | `GET`: the policy for this party. `POST`: a withdrawal, or erasure |
| `merge`                                  | The identity merge prompt, and its answer                          |
| `csp-report`                             | Intake of Content-Security-Policy reports                          |
| `report`                                 | Intake of the page script's reports                                |
| `gate.js`                                | The page script                                                    |
| `gate-jwks.json`                         | The middleware's public keys                                       |

## Configuration

Variables only; `wrangler.jsonc` is generic and documents each one.

| Variable              | Meaning                                                                      |
| --------------------- | ---------------------------------------------------------------------------- |
| `APP`                 | The slug of the app or site. Required                                        |
| `CORE_URL`            | Where core answers. Required                                                 |
| `ORIGIN`              | Where requests are forwarded. Empty: the origin behind the Worker's route    |
| `SITE_ORIGIN`         | The site's public origin, the `iss` of what is signed. Empty: the request's  |
| `POLICY_SOURCE`       | `served` (an app with the SDK) or `authored` (the policy is written in core) |
| `CSP_MODE`            | `report-only` (default) or `enforce`                                         |
| `CONSENT_VALIDITY`    | ISO 8601 duration, default `P1Y`                                             |
| `PORTAL_URL`          | The privacy portal. Empty: `CORE_URL`                                        |
| `RETIRED_PUBLIC_KEYS` | A JWKS of retired keys that are still accepted                               |
| `CACHE_SECONDS`       | Freshness of cached documents, 60 or more                                    |
| `SIGNING_KEY`         | Secret. The Ed25519 private key as a JWK                                     |

Bindings: `CACHE` (KV; caches and merges in progress, never a record) and `OUTBOX` (queue, with
this Worker as its consumer).

With `POLICY_SOURCE=authored` the middleware fetches nothing from the origin: no `PRIVACY.md`, no
route map, no identity. Every party is an anonymous visitor, and no route is validated before
forwarding. Cookies, scripts and hosts are still enforced from the authored declarations.

### Key rotation

1. Make a new key. Put the public half of the old one into `RETIRED_PUBLIC_KEYS`.
2. Set `SIGNING_KEY` to the new key and deploy.
3. A cookie signed with the retired key is accepted and signed again on the same response.
4. Remove the retired key when no cookie can still carry it (400 days), or earlier: a cookie that
   does not verify is ignored, and the visitor is asked again.

Core reads the key set from `gate-jwks.json` to verify gate tokens and receipts. Receipts do not
expire, so core should keep the keys it has seen.

## Observability

Invocation logs are off, so Cloudflare records no request line. The Worker logs one JSON line per
event with an event name and a code (`src/log.ts`): never a URL, a query string, a header, a
cookie, an ID or a value. Findings and reports carry paths without query strings.

## Layout

| Path                            | Content                                                                                        |
| ------------------------------- | ---------------------------------------------------------------------------------------------- |
| `src/index.ts`                  | The `fetch` and `queue` handlers                                                               |
| `src/handle.ts`                 | The request path                                                                               |
| `src/response.ts`               | The response path; `src/html.ts` is the HTMLRewriter part                                      |
| `src/decide.ts`                 | Jurisdiction, signal, entitlements, prompting, route action                                    |
| `src/party.ts`                  | Visitor, identity and party cookies; who the party is                                          |
| `src/sources.ts`                | Policy in force, route map, app keys, observing `PRIVACY.md`                                   |
| `src/cache.ts`                  | Memory, then KV, stale-while-refreshed                                                         |
| `src/consent/`                  | The posted interaction to a proof; records, receipts, withdrawals                              |
| `src/routes/`                   | The middleware's own paths                                                                     |
| `src/pages/`                    | Its pages: layout, plain CSS, texts (English, German), Markdown, rights                        |
| `src/reports.ts`                | Findings and drift, counted per isolate and sent at most once a minute                         |
| `src/outbox.ts`, `src/queue.ts` | What goes to core after the response, and its delivery                                         |
| `page/`                         | The two browser scripts: `gate.ts` (page script), `consent.ts` (consent page and merge prompt) |
| `scripts/build-page.mjs`        | Bundles `page/` into `src/pages/assets.generated.ts`                                           |

After changing `page/`: `pnpm --filter @consentedge/gate page`. `pnpm test` fails while the
generated file is stale.

## Tests

```sh
pnpm --filter @consentedge/gate typecheck
pnpm --filter @consentedge/gate test       # Vitest in workerd
pnpm --filter @consentedge/gate test:e2e   # Playwright, Chromium
```

- `test/` runs the Worker in workerd with its real local KV namespace and queue. Core is a small
  protocol-conformant double (`test/workers/core-double.ts`), the app a test origin
  (`test/workers/origin.ts`). Both are real Workers of the same runtime, written with the schema
  package; a router Worker stands for the network. Nothing is mocked.
- `e2e/` starts the three under `wrangler dev` (`node e2e/server.ts`, ports 8785 to 8787, movable
  with `E2E_GATE_PORT`, `E2E_GATE_CORE_PORT`, `E2E_GATE_ORIGIN_PORT`) and drives Chromium: the
  consent page, the proof it records (verified with the schema package's verifier), the page
  script and a withdrawal. `GATE_SCREENSHOTS=<directory>` also writes screenshots of the consent
  page.
- The double of core is not core. The integration with the real core is tested elsewhere.

## Choices where the protocol is silent

- **Asking.** Every page navigation (`GET`) of a party that must be asked is redirected to the
  consent page, not only pages whose route needs consent. API requests are never redirected.
- **A declined declaration** is offered again when the party opens a page whose route needs it,
  because the protocol answers such a page with the consent page. Other pages do not ask again.
- **Changing a choice.** The policy page has one "Withdraw" control per granted declaration, a
  link to the consent page to choose again, and an erasure control. A withdrawal and an erasure
  request made there are events with the origin `gate`.
- **Erasure** answers with `Clear-Site-Data: "cookies", "storage"` and expires every cookie the
  request carried, the middleware's own included.
- **Identity.** "Nobody is signed in" is kept in the identity cookie for five minutes, so the app
  is not asked on every request. The app is asked only when the request carries cookies an
  anonymous party may send.
- **A signed-in party whose state is not held yet** (first request after sign-in) is entitled to
  nothing optional and is not asked; its state is fetched from core after the response and kept
  in the party cookie and in KV.
- **Merge.** On the first request that carries both a visitor cookie and an assertion, the merge
  is sent to core after the response. A conflict answer is kept in KV; the next page navigation
  is redirected to the merge prompt. The prompt offers exactly the conflicting declarations,
  unselected, with one `confirm` button.
- **Unmapped requests.** A request the route map does not know is forwarded. It is reported as
  `route_unmapped` only when the answer is a successful HTML or JSON document, since the map
  lists pages and endpoints, not every file.
- **Cookies.** A `Set-Cookie` that removes a cookie (`Max-Age=0`) always passes. An expired
  cookie is expired for `Path=/` of the host; the page script also tries the parent paths and
  domains of the page.
- **Pages of the app** get `Cache-Control: private, no-cache` unless they say `no-store`, and
  lose `ETag` and `Last-Modified`: they are made for one party.
- **Reports.** Each distinct finding is sent at most once a minute per isolate, with a count.
- **Language.** The middleware's own texts follow the policy's locale: German for `de`, English
  otherwise.
- **Rights section.** `src/pages/rights.ts` holds general texts by jurisdiction. They are not
  legal advice for a particular site.

## Known limitations

- Findings and drift are counted in the isolate's memory. Counts of an isolate that is evicted
  before its next request are lost.
- The page script covers `document.cookie`, `cookieStore.set` and `localStorage`. It does not
  cover `sessionStorage`, IndexedDB, or cookies set by scripts in frames of other origins.
- Script tags are decided as they pass. A script added at run time is left to the
  Content-Security-Policy, which blocks only in `enforce` mode.
- An optional declaration a party cannot consent to (an organisation's, for a visitor) is shown
  on the consent page as "not chosen yet", without a box.
- HTML answers are rewritten as a stream; `Content-Length` is removed.
