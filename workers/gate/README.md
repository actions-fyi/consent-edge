# @consentedge/gate

The middleware (protocol §12): a Cloudflare Worker on a site's routes, in the deployer's account,
in front of any origin. It serves the consent. Nothing else can.

It imports every protocol type, name, route, hash and decision from `@consentedge/schema`. What
is in this package is the plumbing around those decisions, the pages and the two browser scripts.

## What it does

On a request:

1. Answers its own paths under `/.well-known/consentedge/` and never forwards them. The three
   documents the app serves under the same prefix (`PRIVACY.md`, `routes.json`, `identity`) are
   passed on, with no cookie set.
2. Resolves the jurisdiction from Cloudflare's location data (`request.cf.country`,
   `request.cf.regionCode`) and reads the Global Privacy Control signal.
3. Establishes the party: the visitor cookie, or the app's identity assertion (identity cookie,
   else the app's identity path, asked at most once in five minutes).
4. Loads the policy in force (from core) and the route map (from the app), both cached.
5. Decides the declarations of the requested route, for the request's path: a declaration with
   zones is active only inside them. API request without consent: a `consent_required` problem.
   Web page: a redirect to the consent page when the party must be asked at this visit for
   something that is active on the path, otherwise the page is forwarded without the feature. A
   declaration no approved version offers: a `declaration_not_offered` problem, or the page with
   a warning.
6. Forwards with the signed `Consentedge-Consent` header, without the cookies the party may not
   send on this path and without the middleware's own cookies.

On the response:

1. Removes `Consentedge-Identity` and `Consentedge-Processed`, keeps the identity, and compares
   the processed declarations with the route map and with the zones. Mismatches are drift
   reports.
2. Filters `Set-Cookie`, and expires cookies the party is entitled to nowhere on the site.
3. For HTML: removes script tags no entitled declaration permits (HTMLRewriter), puts the nonce
   on the ones it keeps, sends the Content-Security-Policy, injects `gate.js` first in the page,
   and adds a footer with the permanent links to the policy and the privacy portal.
4. After the response: sends findings, drift, Content-Security-Policy reports and records to the
   outbox queue. The queue consumer posts them to core in batches.

Without a request:

1. The consumer of the dead-letter queue stores every message that ran out of retries.
2. The scheduled run (every five minutes) offers the stored messages to core again and tells
   core how many records wait and since when.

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
| `poke`                                   | `POST` from core: records of subjects changed; signed by core      |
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
| `PORTAL_URL`          | The privacy portal. Empty: `CORE_URL`                                        |
| `RETIRED_PUBLIC_KEYS` | A JWKS of retired keys that are still accepted                               |
| `CACHE_SECONDS`       | Freshness of cached documents, default 60. Lower: changes are seen sooner    |
| `SIGNING_KEY`         | Secret. The Ed25519 private key as a JWK                                     |

The validity of a consent, the ask-again lead, the mode of the Content-Security-Policy, the
regional rules chosen for the site and the deployment's rights sections are not variables. An
administrator sets them in core's dashboard; the middleware reads them from core
(`GET /v1/apps/{app}/settings`, cached like the policy in force) and core computes consent states
with the same values. Until core has answered once the middleware uses the defaults: twelve
months, asking again from 90 days before the end, `report-only`, every shipped rule. A rights
section of the deployment that fits the visitor replaces the middleware's general text.

Bindings and triggers:

| Name     | Kind  | Content                                                                        |
| -------- | ----- | ------------------------------------------------------------------------------ |
| `CACHE`  | KV    | Caches and merges in progress, never a record                                  |
| `OUTBOX` | Queue | What goes to core. This Worker consumes it, and its dead-letter queue as well  |
| `HELD`   | KV    | Messages that ran out of retries, until core takes them. Nothing in it expires |
| cron     |       | `*/5 * * * *`: offers what is in `HELD` to core again and reports what waits   |

The Worker tells the dead-letter queue from the outbox by the ending `-dlq` of its name
(`DEAD_LETTER_SUFFIX`). Keep the ending when the queues are renamed.

With `POLICY_SOURCE=authored` the middleware fetches nothing from the origin: no `PRIVACY.md`, no
route map, no identity. Every party is an anonymous visitor, and no route is validated before
forwarding. Cookies, scripts and hosts are still enforced from the authored declarations.

### Key rotation

1. Make a new key. Put the public half of the old one into `RETIRED_PUBLIC_KEYS`.
2. Set `SIGNING_KEY` to the new key and deploy.
3. A cookie signed with the retired key is accepted and signed again on the same response.
4. Remove the retired key when no cookie can still carry it (the site's validity after the
   rotation), or earlier: a cookie that does not verify is ignored, and the visitor is asked
   again.

Core reads the key set from `gate-jwks.json` to verify gate tokens and receipts. Receipts do not
expire, so core should keep the keys it has seen.

## Observability

Invocation logs are off, so Cloudflare records no request line. The Worker logs one JSON line per
event with an event name and a code (`src/log.ts`): never a URL, a query string, a header, a
cookie, an ID or a value. Findings and reports carry paths without query strings.

## Layout

| Path                            | Content                                                                                        |
| ------------------------------- | ---------------------------------------------------------------------------------------------- |
| `src/index.ts`                  | The `fetch`, `queue` and `scheduled` handlers                                                  |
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
| `src/held.ts`                   | The dead-letter queue's consumer, the stored messages, the scheduled run, the waiting report   |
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

- `test/` runs the Worker in workerd with its real local KV namespaces and queues. Core is a
  small protocol-conformant double (`test/workers/core-double.ts`), the app a test origin
  (`test/workers/origin.ts`). Both are real Workers of the same runtime, written with the schema
  package; a router Worker stands for the network. Nothing is mocked. In the tests the outbox
  gives up after one retry, so a message core does not take reaches the dead-letter queue at
  once; the scheduled run is called as the cron trigger would call it.
- `e2e/` starts the three under `wrangler dev` (`node e2e/server.ts`, ports 8785 to 8787, movable
  with `E2E_GATE_PORT`, `E2E_GATE_CORE_PORT`, `E2E_GATE_ORIGIN_PORT`) and drives Chromium: the
  consent page, the proof it records (verified with the schema package's verifier), the page
  script, a withdrawal with its guidance, and a zone: its entry, its consent page and what is
  permitted inside and outside it. `GATE_SCREENSHOTS=<directory>` also writes screenshots of the consent
  page.
- The double of core is not core. The integration with the real core is tested elsewhere.

## Choices where the protocol is silent

- **Asking.** Every page navigation (`GET`) of a party that must be asked for something that is
  active on the requested path is redirected to the consent page, not only pages whose route
  needs consent. API requests are never redirected.
- **Zones.** The consent page decides for the path of its `return` parameter, without the query.
  A return to one of the middleware's own pages (the policy page) has no path: the question is
  then for the site as a whole, every declaration is active and no required one is presented.
  The policy page and the merge prompt decide the same way.
- **What the consent page shows.** A party that has not answered the policy version in force
  gets the whole policy. Declarations the page does not present are shown without a box, also
  those of a zone the party is not in. A party that has answered gets the free text and only the
  declarations the page presents: those of the zone it enters, the ones that are due again, or
  the one it switches on.
- **A required declaration of a zone** is entitled once it was presented. A party that is never
  asked (a member who may not consent, a signed-in party whose state is not held yet) is not
  presented it: its API requests inside the zone are refused, its pages are forwarded.
- **Leaving a zone expires nothing.** A cookie of a zoned declaration that the browser sends
  outside the zone is kept from the app and is no finding. A `Set-Cookie`, a script tag and a
  write by a script outside the zone are refused and are findings with the decision
  `outside_zone`. The page script sends the path of its page with a report (`l`), so that the
  names are decided for that path.
- **A route outside the zones** of a declaration it can reach is reported as `route_outside_zone`
  when a request matches it. The request is not stopped: the declaration is not active there.
- **The two periods.** From the validity less the lead on, a page navigation is redirected to
  the consent page, which offers what is due. Until the party answers, and at most to the end of
  the validity, the consent counts: API requests and pages get the feature.
- **The visitor cookie** lasts as long as the consent in it: `Max-Age` and the token's `exp` are
  what is left of the validity since the visitor's last answer. A cookie whose consent has run
  out under the site's current validity is removed, and the visitor is new.
- **A declined or withdrawn declaration** never interrupts a page. The page is forwarded and the
  app leaves the feature out. The party changes its choice on the policy page.
- **The page token** is in the page's data and posted back with the choice. Used tokens are
  kept in KV (`<app>:page:<jti>`) until they run out. KV is eventually consistent, so two posts
  of one token that arrive within moments at different places can both pass.
- **Global Privacy Control.** A declaration the signal refuses is not in the prompt. The policy
  page shows a control for it, "Allow in spite of the signal", which opens the consent page with
  `switch=<declaration>`. That page offers exactly this declaration. A visitor without a cookie
  can use it too.
- **Changing a choice.** The policy page has one "Withdraw" control per granted declaration, a
  link to the consent page while something is unanswered, an "Allow" control for every
  declaration the party declined or withdrew, and an erasure control. "Allow" opens the consent
  page with `switch=<declaration>`, like the control for what the signal refuses. A choice is
  never asked again by itself for the same policy version; this is how the party changes it. A
  withdrawal and an erasure request made there are events with the origin `gate`.
- **Deletion guidance.** After a withdrawal the policy page is opened with
  `withdrawn=<declaration>`, after an erasure request with `erased=1`, and shows what
  `deletionGuidance` gives for that declaration, or for all. The parameter is added only when
  there is guidance. The text is escaped; a link is shown only if `deletionLinkProblem` accepts
  it. The guidance is the policy's and names no party, so the page shows it to whoever opens it.
- **Erasure** answers with `Clear-Site-Data: "cookies", "storage"` and expires every cookie the
  request carried, the middleware's own included.
- **Identity.** "Nobody is signed in" is kept in the identity cookie for five minutes, so the app
  is not asked on every request. The app is asked only when the request carries cookies an
  anonymous party may send.
- **A signed-in party whose state is not held yet** (first request after sign-in) is entitled to
  nothing optional and is not asked; its state is fetched from core after the response and kept
  in the party cookie and in KV.
- **A party in several browsers.** What the middleware records for a signed-in party is kept in
  KV at once. A request whose party cookie holds an older state is decided with the newer one, so
  a choice made in another browser, or by a representative of the organisation, counts from the
  next request. What core records without the middleware (the privacy portal, events of the
  app) arrives at once: core pokes `/.well-known/consentedge/poke`, and the middleware keeps
  core's state for the party as the one that stands. Without a poke it arrives with the next
  renewal, within five minutes.
- **No effect without a record.** A choice is put into the outbox queue before the response.
  If the queue refuses it, the answer is status 503 and no cookie is set. If core refuses the
  record for good, the state computed from it is dropped: a signed-in party gets core's state, a
  visitor's cookie is removed at the next request (one KV read per request with a visitor
  cookie) and the visitor is asked again.
- **Waiting records.** The outbox retries a message 20 times, with a delay that grows to 15
  minutes. Then the message is in the dead-letter queue. The Worker consumes that queue: it
  writes the message to `HELD` and acknowledges it only then. The scheduled run offers at most 100 held messages to core, oldest first, in groups of 25, and ends after the first group in which core could not take a message. What
  core takes or refuses for good is removed. After each intake and each run the Worker posts
  `{ waiting, since, reportedAt }` to core: the number of held records (a consent, a merge, each
  event of a batch; reports are held but not counted) and the time the oldest was handed to the
  outbox.
- **A choice whose record waits stays in effect.** A visitor's state is in its cookie. A
  signed-in party's state that the middleware computed itself stands against an older state of
  core for as long as core's consent version is lower. There is no time limit. It ends when core
  has the record, or refuses it for good.
- **Merge.** On the first request that carries both a visitor cookie and an assertion, the merge
  is sent to core after the response. A conflict answer is kept in KV; the next page navigation
  is redirected to the merge prompt. The prompt offers exactly the conflicting declarations,
  unselected, with one `confirm` button.
- **Unmapped requests.** A request the route map does not know is forwarded. It is reported as
  `route_unmapped` only when the answer is successful and carries `Consentedge-Processed`: the
  map lists what the app's handlers answer, not the files of the site or the SDK's own endpoints.
- **Cookies.** A `Set-Cookie` that removes a cookie always passes, rewritten by the middleware
  to `name=; Max-Age=0` with the `Path` and `Domain` the app gave. What a removal is, is decided
  by `removesCookie` of the schema package. Cookies the party is not entitled to are expired on
  every response that carries them, for the host and its parent domains and for `/` and the
  prefixes of the requested path; the page script does the same for the page it runs on. Only the
  middleware's three exact cookie names are its own; any other name is decided by the
  declarations.
- **The app's documents** under the reserved prefix (`PRIVACY.md`, `routes.json`, `identity`) are
  passed on without cookies set and without the contract headers. Only the identity path gets
  request cookies, the ones an anonymous party may send.
- **No route map.** When the app serves no usable map, requests are forwarded without validation
  and the drift report `route_map_missing` is sent.
- **Paths.** The request path is normalised once (`normalizeRequestPath`); the app is sent the
  normalised path. A path that does not decode is answered with `invalid_request`.
- **Pages of the app** get `Cache-Control: private, no-cache` unless they say `no-store`, and
  lose `ETag` and `Last-Modified`: they are made for one party.
- **Reports.** Each distinct finding is sent at most once a minute per isolate, with a count.
  Content-Security-Policy reports are taken without a session; a report that says it comes from
  another site is dropped, and an isolate passes on at most 300 violations a minute.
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
- A dead letter that cannot be written to `HELD` is retried 100 times, a minute apart. After
  that, or when the queue's retention ends, it is lost.
- A held message whose stored value cannot be read is never removed. It is logged at every run and keeps counting.
- A signed-in party's state that waits for its record is kept in `CACHE` for 30 days after the
  party's last request. A party that stays away longer while the record still waits gets core's
  older state until the record arrives.
- Whether a route lies inside zones is decided once per route and zone list and isolate. For a
  pattern too large to decide (50 000 states) the answer is "no", and the route is reported.
