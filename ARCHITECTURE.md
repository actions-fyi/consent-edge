# Architecture

How consentedge is built, as the code stands. The wire format is in [PROTOCOL.md](PROTOCOL.md);
this document says which component does what, where state lives, and how the main flows run.
Comments in the code cite sections of this document as "architecture, …".

Words used throughout:

| Word            | Meaning                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------- |
| Declaration     | The unit of consent: one block of the policy with its data, hosts, scripts, cookies, …         |
| Party           | Who a request is for: a person, an organisation, or an anonymous visitor. "Subject" in records |
| Privacy contact | The administrator the deployment names to approve policy versions                              |
| Entitled        | A declaration may run for a party now (protocol §8)                                            |
| Finding         | A cookie, storage key, script or host the middleware blocked or did not know                   |
| Drift           | Code and declarations that no longer agree, found in the repository or at run time             |

## Components

```mermaid
flowchart LR
  subgraph repo["App repository"]
    privacy["PRIVACY.md"]
    cli["CLI and analyzer: check, update"]
    lock["lock file, route map, build module"]
  end
  subgraph site["The site, deployer's account"]
    gate["Middleware (workers/gate)"]
    gatekv[("KV: caches, held records. Queue: outbox")]
    subgraph appw["App Worker"]
      sdk["SDK"]
      appdb[("App D1: events, outbox, labelled data")]
    end
  end
  subgraph corew["Core Worker"]
    api["Protocol API /v1"]
    admin["Admin API and dashboard"]
    user["User API and privacy portal"]
    coredb[("D1: policies, log, proofs, reports")]
    queue[["Queue: webhooks, hand-over, notifications"]]
    r2[("R2: archive, checkpoint")]
  end
  privacy --> cli --> lock
  lock -. "built into the app" .-> sdk
  browser["Browser"] <--> gate
  gate <--> gatekv
  gate -- "consent header" --> sdk
  sdk -- "identity, processed declarations" --> gate
  sdk <--> appdb
  gate -- "policy seen, consents, merges, reports (gate token)" --> api
  sdk -- "events, sync (app token)" --> api
  queue -- "signed webhooks, /export, /erase" --> sdk
  api <--> coredb
  admin <--> coredb
  user <--> coredb
  api --> queue
  corew --> r2
  browser -- "identity token" --> user
  contact["Privacy contact"] -- "Access or OIDC" --> admin
```

| Component   | Package                    | Role                                                                                                                                                   |
| ----------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Schema      | `@consentedge/schema`      | The protocol as types, Valibot schemas and pure functions. Every decision (entitlement, prompting, merge, comparison, drift) is a function here        |
| Core        | `@consentedge/core`        | One Worker per deployment: policy versions, the event log, proofs of consent, reports, requests; the protocol API; the admin and user APIs, dashboards |
| Middleware  | `@consentedge/gate`        | One Worker per site, on the site's routes. Serves the consent page, validates requests, checks responses, reports to core                              |
| SDK         | `@consentedge/sdk`         | Runs inside an app's Worker. Labels data, ties code to declarations, keeps the app's copy of its parties' records, deletes labelled data               |
| Analyzer    | `@consentedge/analyzer`    | Builds the graph of an app's data paths from its TypeScript source                                                                                     |
| CLI         | `@consentedge/cli`         | `init`, `check`, `update` in the app's repository. Talks to no server                                                                                  |
| Plugin API  | `@consentedge/plugin-api`  | Extension interfaces for core and the build-time registry                                                                                              |
| Example app | `@consentedge/example-app` | A Worker integrated with the SDK, and the end-to-end tests of the whole system                                                                         |

Who owns the policy decides how a site is set up:

- **An app with the SDK** owns its policy: a `PRIVACY.md` in its repository, which the app
  serves. The middleware reads it and hands new content to core.
- **A site without the SDK** has its policy written in the admin dashboard, in the same format.
  The middleware then runs with `POLICY_SOURCE=authored` and fetches nothing from the site.

Nothing connects a repository to core. The policy reaches core because the app serves it.

Core serves both dashboards as separate route trees: `/admin/` with `/admin/api`, and `/user/`
with `/user/api`. Each has its own authentication. They are static single-page apps (Svelte 5)
served through the assets binding.

### Inside core

| Path in `workers/core/src` | Concern                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------- |
| `index.ts`, `app.ts`       | Entry points (`fetch`, `queue`, `scheduled`), the Durable Object export, route assembly  |
| `http/`                    | Protocol header, problem documents, input parsing, `withStore()`                         |
| `auth/`                    | `requireCaller("app" \| "gate")`, `requireAdmin()`, `requireUser()`; key-set cache       |
| `routes/`                  | One module per group of endpoints                                                        |
| `policy/`                  | Observing content, numbering and comparison, the lifecycle, serving, deployment settings |
| `consents/`                | Checking and storing a consent with its receipt and proof; consent state; identity merge |
| `reports/`                 | Intake of findings, drift and Content-Security-Policy reports                            |
| `events/`                  | Intake screening and `planAppend`, which computes every row an append writes             |
| `user/`, `admin/`          | The logic of the privacy portal and of the admin API                                     |
| `requests/`                | Data-subject requests, deletion tasks, and when an erasure is complete                   |
| `webhooks/`, `queue.ts`    | Queue messages, signed calls to apps, the consumer of the queue and of its dead letters  |
| `scheduled.ts`             | The scheduled jobs                                                                       |
| `log/`, `archive/`         | The hash chain, signed checkpoints, log segments in R2                                   |
| `plugins/`                 | The plugin registry of the build, the built-in plugins, notification dispatch            |
| `store/`                   | The only place that touches D1. `Store` interface, D1 implementation, migration          |

### Inside the middleware

`workers/gate/src`. Every decision comes from the schema package; this package is the plumbing
around the decisions, the pages and two browser scripts.

| Path                      | Concern                                                                           |
| ------------------------- | --------------------------------------------------------------------------------- |
| `handle.ts`               | The request path: own paths, party, policy, route decision, forwarding            |
| `response.ts`, `html.ts`  | The response path: headers, cookies, script tags (HTMLRewriter), CSP, the footer  |
| `decide.ts`               | Jurisdiction, the Global Privacy Control signal, entitlements, prompting          |
| `party.ts`                | The visitor, identity and party cookies; who the party is                         |
| `sources.ts`, `cache.ts`  | Policy in force, route map, app keys; memory, then KV, refreshed in background    |
| `consent/`, `routes/`     | The posted choice turned into a record, proof and receipt; the middleware's paths |
| `pages/`                  | The consent page, policy page, merge prompt; texts in English and German          |
| `reports.ts`, `outbox.ts` | Findings and drift; what goes to core after the response                          |
| `queue.ts`, `held.ts`     | Delivery to core; what ran out of retries is held and offered again by the cron   |
| `page/` (beside `src/`)   | The page script (`gate.js`) and the consent page's script                         |

### Inside the SDK

`withConsentedge` wraps the app's handlers. Code on the request path reads and writes the
app's D1 database only. `core-client.ts` is the only module that sends requests to core, and
only background work (`sync.ts`, `outbox.ts`, `tasks.ts`, `requests.ts`, `maintenance.ts`) and
the webhook handler use it. Every labelled write and every outbound request keeps a holding
(`holdings.ts`): whose data went where, never the value. What cannot be delivered to core (an
event, a deletion task) rests in the app's database, and the scheduled run offers it again
until core takes it. The party of a request travels in an `AsyncLocalStorage`, so the Worker needs
the `nodejs_compat` flag.

### The analyzer and the CLI

The analyzer is an abstract interpreter over the TypeScript compiler API. It reads the SDK's
calls by name and builds the `DataGraph` (protocol §13). It only builds the graph. Everything
that judges a graph is in the schema package: `validateGraph` for validity, `diffGraph` with
`compareDeclarations` through `detectDrift` for change. Neither the analyzer nor the CLI has a
detector for a particular kind of change.

## Storage

### Core

One D1 database per deployment. Access only inside `workers/core/src/store/`, enforced by a
boundary check in lint (`scripts/check-store-boundary.mjs` and an oxlint rule).

| Table              | Content                                                                                               |
| ------------------ | ----------------------------------------------------------------------------------------------------- |
| `apps`             | Slug, JWKS URL, endpoint base URL, middleware origin, validity, ask-again lead, CSP mode, rules       |
| `policies`         | Every policy content per app: number, root hash, source, the text, state, tier, comparison, values    |
| `events`           | The log: position, event ID, app, the event as canonical JSON, previous and own entry hash            |
| `consent_proofs`   | The proof of consent and the receipt of a consent record, by app and event ID                         |
| `findings`         | One row per finding: kind, decision, name, pattern, declaration, host, where seen, count, first, last |
| `drift_reports`    | One row per run-time drift: kind, method, path, declarations, policy version, count, first, last      |
| `csp_violations`   | One row per Content-Security-Policy violation, with count, first and last time                        |
| `digests`          | Subject digest per app and bucket                                                                     |
| `digest_buckets`   | Bucket digest per app                                                                                 |
| `requests`         | Data-subject requests: deadline, status, declaration, the app's ID, the two event IDs, what it said   |
| `deletion_tasks`   | Manual deletion steps: the task as the app sent it, by its hash, open or done, when and by whom       |
| `waiting_messages` | Queue messages core took from its dead-letter queue, kept until the scheduled run delivered them      |
| `waiting_reports`  | The latest count of records each middleware and app holds for retry. No party, no record              |
| `settings`         | Deployment settings: privacy contact, template variable values, rights sections, plugin configuration |
| `seen_tokens`      | IDs of identity tokens already used, until they expire                                                |
| `write_budgets`    | Events recorded per subject and hour through the user API                                             |
| `archive_segments` | Stretches of the log written to R2, with their anchor hashes                                          |

Other bindings:

| Binding                        | Kind           | Use                                                                                  |
| ------------------------------ | -------------- | ------------------------------------------------------------------------------------ |
| `MIGRATION_LOCK`               | Durable Object | Durable Objects: migration lock. One schema migration at a time                      |
| `CACHE`                        | KV             | Caches only: key sets of apps, middlewares and issuers, plugin caches. Never records |
| `WEBHOOK_QUEUE`, `WEBHOOK_DLQ` | Queues         | Queues: webhook delivery, hand-over, notifications. Core consumes both queues        |
| `ARCHIVE`                      | R2             | R2: archive of old events (log segments) and the signed log checkpoint               |
| `ASSETS`                       | Static assets  | The two dashboards                                                                   |

How the store works:

- **The log is one hash chain for the deployment.** Each entry names the previous entry's hash.
  Positions are explicit and consecutive. An append reads a snapshot, plans every row
  (`planAppend`, pure) and writes them in one D1 batch, which is a transaction. If another
  writer appended in between, the insert collides on the position and the append is planned
  again (up to 24 times, then 429 with `Retry-After`).
- **No policy content is ever deleted or changed.** A row of `policies` only changes its state.
- **There is no grants table.** The consent state of a party is computed from its events when
  it is read, because it depends on the version in force and on the time.
- **Digests are kept current on write.** Sync reads never look at events: the root is 256 rows,
  a bucket one index range.
- **Lifecycle changes are compare-and-set.** A policy version or request changes only if it is
  still in the expected state. Coming into force is one transaction; there is no lock.
- **The proof is written before its event,** so an event in the log always has its proof.
- **Nothing is lost in the dead-letter queue.** Core consumes it: each message is written to
  `waiting_messages` and then acknowledged. The scheduled run offers the messages again, with
  a wait that grows to one hour, until each is delivered or has nobody to go to.
- **The schema migrates at runtime.** The first request of an isolate asks the database for its
  newest applied migration. If the build carries newer ones, the `MigrationLock` Durable Object
  applies them, one transaction each. There is no deploy step for the database. A migration
  must therefore work with the previous deployment's code: add first, remove in a later
  release.

### Middleware

The middleware is not where records live. What it keeps is a cache or on its way to core.

| Where                   | Content                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------ |
| `CACHE` (KV) and memory | The policy in force, the route map, key sets; the state of signed-in parties; merges in progress |
| `OUTBOX` (queue)        | Consents, withdrawals, findings, drift and CSP reports on their way to core. Its own consumer    |
| `HELD` (KV)             | Messages of the outbox that ran out of retries, until core takes them. Nothing in it expires     |
| Isolate memory          | Counters of findings and drift, sent at most once a minute                                       |

### Browser

All set by the middleware on the site's own host. On a plain `http:` site, which is the local
machine, the names have no `__Host-` prefix.

| Cookie                        | Content                                                                            | Lifetime                                   |
| ----------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------ |
| `__Host-consentedge`          | The visitor cookie: a random ID and the signed consent state. Set only on a choice | The site's validity, from the last consent |
| `__Host-consentedge-party`    | The signed consent state of the signed-in party                                    | 1 hour                                     |
| `__Host-consentedge-identity` | The app's last identity assertion, or that nobody is signed in                     | 5 minutes at most                          |

The cookies are `HttpOnly`. The visitor ID is random: it is not derived from an IP address, a
user agent or any fingerprint. The dashboards set no cookie and use no browser storage.

### App (SDK)

The SDK keeps its tables in the app's own D1 database under a prefix (default `consentedge_`)
and creates them itself: `events`, `outbox`, `digests`, `buckets`, `dirty`, `meta`, `deletions`,
`requests`, `seen`, `holdings`, `tasks`, `migrations`. `packages/sdk/README.md` describes each.
Nothing derived is stored: grants are computed from the events.

The app's own data lives in stores the app declares to the SDK (D1 tables, KV, R2, queues), with
the declaration of each column or store. Deletion on withdrawal, erasure and the retention
sweep work from these labels. The app writes no deletion code. Where data left for a place the
SDK cannot delete at, the holdings say so, and the policy's `deletion` rules say what happens.

### Repository

Four files, all checked in: `PRIVACY.md` (written by people), and `consentedge.lock.json` (the
graph and the declarations as they last agreed), `routes.json` (the route map) and
`consentedge.build.ts` (the module the SDK reads), written by `consentedge update`.

## Flows

### Policy: from observed to in force

```mermaid
sequenceDiagram
  participant Dev as Developer
  participant App
  participant Gate as Middleware
  participant Core
  participant PC as Privacy contact
  Dev->>App: deploy a build with a changed PRIVACY.md
  Gate->>App: GET /.well-known/consentedge/PRIVACY.md (cached)
  Gate->>Core: POST policy/observed (after a response)
  Core->>Core: new content: next number, compare with the version in force, pending
  Core-)PC: notification (queue, notifier plugins)
  PC->>Core: approve, with a value for every variable
  Note over Core: at effectiveAt, at once or by the scheduled run
  Core->>Core: in force, the previous version superseded, in one transaction
  Core-)App: policy.in_force webhook (queue)
  Gate->>Core: GET policy (cache refresh)
  Note over Gate: visitors are asked again
```

1. In the repository, `consentedge update` has written the build module with the text of
   `PRIVACY.md`. The app serves that text. Template variables are still as written.
2. The middleware reads the served file from time to time and reports it to core. Content whose
   root hash is that of the app's latest version is `known`. Anything else becomes a new
   `pending` version with the next number. Content that does not parse is answered with its
   issues and stored nowhere.
3. Core compares the new content with the version in force (`comparePolicies`) and stores the
   tier (`editorial`, `additive`, `breaking`), the reasons, broken revision rules and which
   declarations people are asked about again.
4. The privacy contact is told through the queue and decides in the admin dashboard. Approval
   needs a value for every template variable and is refused while a revision rule is broken.
   The values are stored with the version, so what was approved is what is served.
5. The version comes into force at its date. Until then the previous version stays in force
   and the app keeps working with existing permissions. A route that needs a declaration no
   approved version offers fails for API requests and shows a warning on pages.
6. For a site without the SDK the same starts at step 3: an administrator writes the content in
   the admin dashboard (`policy/authored`).

A new policy version is a new product version: every party with something to decide is asked
again, whatever it answered before. Nobody is asked twice for the same version. This holds per
declaration: a consent record states what was presented, and what was presented once for a
version is not presented again.

### A request through the middleware

```mermaid
sequenceDiagram
  participant B as Browser
  participant Gate as Middleware
  participant App
  participant Core
  B->>Gate: request
  Gate->>Gate: jurisdiction, GPC signal, party (cookies), policy and route map (cache)
  alt consent missing for the route
    Gate-->>B: API: problem 403. Page: redirect to the consent page
  else entitled
    Gate->>App: request + Consentedge-Consent, without undeclared cookies
    App-->>Gate: response + Consentedge-Processed, Consentedge-Identity
    Gate->>Gate: compare processed with the route map, filter Set-Cookie, strip script tags, add the CSP
    Gate-->>B: response, with the page script injected into HTML
    Gate-)Core: findings, drift (after the response, through the outbox)
  end
```

1. **Own paths.** The middleware answers its paths under `/.well-known/consentedge/` itself.
2. **Where and who.** It resolves the jurisdiction from Cloudflare's location data and reads
   the Global Privacy Control signal. The party is the signed-in party the app asserted, else
   the anonymous visitor of the visitor cookie, else nobody.
3. **Validation before forwarding.** It looks the request up in the route map
   (`declarationsForRequest`), decides each declaration for the path of the request
   (`entitled`) and acts (`routeAction`).
   - A declaration with **zones** is entitled only on a path inside them. A required one
     counts there once it was presented to the party.
   - `promptDecision` says what the party still has to be shown on this path. On entering a
     zone that is the zone's unanswered declarations and nothing else: a page navigation gets
     the consent page for exactly those, an API request that needs one of them a 403.
   - A consent that is due to be asked again redirects page navigations and still entitles.
4. **Forwarding.** The request goes on with a signed consent token in `Consentedge-Consent`:
   the party, its state, the jurisdiction and the entitled declarations. Cookies that no
   entitled declaration lists are left out.
5. **In the app.** The SDK verifies the header and sets the party once. Declaration code runs
   only when the party is entitled; otherwise the result is a refusal value. The SDK states in
   `Consentedge-Processed` which declarations the request really processed.
6. **Verification after.** The middleware never trusts the app's answer. It compares the
   processed declarations with the route map and the party's entitlements (`compareProcessed`)
   and reports mismatches as drift, also a zoned declaration processed outside its zones. It
   filters `Set-Cookie`, removes script tags no entitled
   declaration permits, and sends a Content-Security-Policy computed from the consent state, so
   the browser also blocks what scripts inject at run time. The policy starts in report-only
   mode per site.
7. **In the page.** The injected page script applies the same decisions to writes to
   `document.cookie` and to local storage, and reports what it blocked.

No page view waits for core. The middleware decides from signed state in cookies and from
cached documents. The one exception is a document that was never fetched: then a request waits
up to 2.5 seconds, and is decided without a policy if core does not answer.

### Consent, with the proof of consent

```mermaid
sequenceDiagram
  participant B as Browser
  participant Gate as Middleware
  participant Core
  participant App
  B->>Gate: GET consent page
  Gate-->>B: the policy, optional boxes unselected, buttons at the end
  Note over B: the page records the interaction and sends nothing
  B->>Gate: POST the choice with the trace (on a button press)
  Gate->>Gate: verify the proof, make the record, sign the receipt
  Gate-->>B: cookie with the new signed state, back to the page
  Gate-)Core: POST consents { event, proof, receipt } (outbox)
  Core->>Core: check record, receipt and proof, then store proof and event
  Core-)App: sync.poke (queue)
  App->>Core: exchange the party's events
```

- **The page.** It renders the approved version for this visitor: variables filled, text
  chosen by jurisdiction, declarations grouped by category, a rights section, and
  consentedge's own section about its opaque IDs, records and the proof. "Allow all" and "Only
  required" are equally prominent; "Allow selected" is beside them.
- **The proof.** The page's script records pointer and touch movement, scrolling and key
  classes (never which key), each with its time since the page was shown. On a press it adds
  the pressed button's text and boundaries and where the press landed. Leaving without a choice
  sends nothing. `verifyProof` checks that the press landed within the button and whether the
  end of the policy was reached (the proof of read). A consent with one key press is valid.
- **The record.** A `consent` event names the policy version, its root hash, each offered
  declaration with its revision and the hash of its text block, what was presented (the
  offered declarations and the required ones of a zone, which have no box), what was granted,
  and the hash of the proof. It holds no text; the stored versions supply it. The middleware signs a receipt
  over the event ID, which covers all of these.
- **The state.** The visitor's cookie carries the new state at once. A visitor who makes a
  choice gets the visitor cookie now, not before.
- **Core** verifies the receipt against the middleware's published keys, and the proof on its
  own, and stores the proof beside the event. The proof is not part of sync: apps get the
  choices, not the trace.
- **Organisations.** Only an authorised representative is asked for an organisation's
  declarations. Other members are checked against the organisation's consent.
- **In the privacy portal** a user can also grant. The portal records a proof the same way and
  core signs the receipt itself.
- **Two periods.** A consent lasts for one validity per site (default one year): the hard
  expiry. From the ask-again lead before it (default 90 days) the party is asked again, and
  until it answers the old consent keeps counting. Both are site settings in the admin
  dashboard; core serves them to the middleware and computes states with them.
- **Global Privacy Control.** A declaration the signal refuses is not offered on the consent
  page. The user can still switch it on: on the middleware's policy page or in the privacy
  portal.
- **Changing a choice.** What a party declined is not offered again for the same version. The
  middleware's policy page has an "Allow" control for it, which opens the consent page for
  that one declaration.

### Withdrawal

- **On the site.** The middleware's policy page has a control per granted declaration. The
  middleware records a `withdrawn` event (origin `gate`), updates the signed state at once, and
  expires the cookies and storage keys that only the withdrawn declaration covers
  (`expiryScope`). The event goes to core through the outbox; core pokes the app. The page
  that follows shows what is left for the user to delete themselves, if the policy says so.
- **In the privacy portal.** Core records the event (origin `core`) and pokes the app. The
  middleware learns of it when it renews the party's state, within minutes.
- **In the app.** `withdraw()` records the event locally (origin `app`). It counts at once in
  the app and is sent to core after the response.
- **Deletion.** When the app stores a withdrawal, from any of the three, or a decline of what
  was allowed before, the SDK writes a deletion order per declaration and carries it out from
  the labels of the stores: rows go, or the declaration's columns are set to `NULL`; KV and R2
  keys of the declaration go. Then it goes through the party's holdings of the declaration:
  what it deleted is dropped, and each holding that needs a manual step becomes a deletion task
  for core ("Data-subject requests" below). The task rests in the app's database and is sent
  after the response, so the withdrawal waits for nobody.

A withdrawal is its own record. Within one identity the latest record decides.

### Identity merge

An anonymous visitor who made choices signs in.

1. The app's response carries an identity assertion. On the first request with both a visitor
   cookie and an assertion, the middleware sends the pair to core after the response.
2. Core decides with `mergeConsent`. A merge carries the visitor's grants and the fact that
   the visitor answered a policy version. "Never consented" is not a refusal, and the visitor's
   withdrawals are not carried.
3. **No conflict:** core records one `merged` event for the account. It links the visitor,
   names the carried grants and carries the answered version: its number and root hash, what
   was presented for it, and what the visitor declined where the account has no answer of its
   own. The account then counts as having answered that version, so what was declined is not
   asked again. Nothing earlier is rewritten.
4. **Conflict:** a grant on one side against a withdrawal on the other, or grants given under
   different policy versions. Core records nothing and lists the conflicts. The middleware
   shows the merge prompt at the next page navigation. The confirmed answer is a new consent
   with its own proof, which supersedes both sides.

### Drift and findings

Three mechanisms watch that code and policy agree.

- **In the repository** (`consentedge check`, in CI). The analyzer builds the data graph. It is
  valid when every path is labelled, every label names a declaration, no label is dropped on
  the way and no input is read around the SDK. Change detection is the structural difference
  (`diffGraph`) between the graph in the lock file and the current one. Any difference that no
  change of the declarations it touches matches is drift (`detectDrift`). A matched difference
  that is breaking raises the declaration's revision, which is all core later sees of it.
- **At run time, routes.** The middleware compares what the app says it processed with the
  route map: a declaration the map does not list, one the party was not entitled to, a missing
  header, an unmapped route. These are drift reports.
- **At run time, the browser.** Every cookie, storage key, script and host that was blocked or
  not known is a finding. Content-Security-Policy reports from browsers go to the middleware's
  report path; core turns each one with a host into a finding. This is the live detection of
  undeclared hosts.

Core stores findings and drift one row per distinct thing, with a count and the first and last
time. The admin dashboard lists them. For a site whose policy is written there, a finding can
be added to a declaration, which makes a new pending version. For an app that owns its policy,
the app's `PRIVACY.md` has to change. No report names a party.

### Export and erasure

```mermaid
sequenceDiagram
  participant U as Privacy portal
  participant Core
  participant Q as Queue
  participant App
  U->>Core: POST /user/api/requests
  Core->>Core: record request_export or request_erasure, deadline one month
  Core->>Q: hand-over, request.created
  Q->>App: POST /export or /erase (signed)
  App-->>Q: { id }
  App->>App: gather or delete from the labelled stores
  App->>Core: POST /v1/apps/{app}/deletion-tasks (what it cannot delete itself)
  App->>Core: POST /v1/requests/{id}/status
  Core->>Core: an erasure waits until the privacy contact marked its tasks done
  Core->>Core: record request_completed, and for an erasure of everything delete the proofs
  U->>Core: GET /user/api/requests/{id}
  Core->>App: GET /requests/{id} (signed)
  App-->>Core: status, download link
  Core-->>U: status, download link
```

Core does not hold the app's data, so it cannot fulfil a request itself. It records the
request, tracks the deadline of one calendar month (labelled "legal rule R1" in the code), hands
the work to the app and records the completion. Completion reaches core by the app's report or
by core's own poll. The download link is the app's; core passes it on and does not store it.

- **In the app** the SDK works from the labels: an export gathers what every declared store
  holds about the party, an erasure deletes it, or only one declaration's data.
- **Deletion tasks.** Where the SDK cannot delete (an outbound host, or a store with a
  `manual` rule), the app sends core a deletion task: declaration, target, a reference to find
  the data, and the instructions of the policy's rule. The privacy contact sees the tasks in
  the admin dashboard and marks each done. Core then tells the app (`deletion_task.done`),
  which drops the holding. An erasure request completes only when the app reported its part,
  core holds as many tasks as the app said it made, and all of them are done
  (`erasureProgress`). A withdrawal leaves tasks too; they belong to no request.
- **Guidance for the user.** A rule of the method `user` makes no task. The privacy portal
  and the middleware's policy page show its text and link after a withdrawal and with an
  erasure request, from the policy version in force.
- **Proofs** of the party, and of a visitor a merge linked to it, are deleted by core when an
  erasure of everything is completed, whoever recorded the completion. The party's grants end
  at the same moment: its state reads as never asked.
- **On the site** the middleware's policy page also has an erasure control. It removes every
  cookie, its own included, clears the site's storage, and sends a `request_erasure` event to
  core. Core follows it as a request and hands it to the app, like one filed in the portal.
- An app without a base URL leaves its requests pending. The deployer fulfils them and marks
  them complete in the admin dashboard.

## Availability

| While core is down                           | What happens                                                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Page views and API requests of the site      | Decided by the middleware from cookies and cached documents, as before                                                         |
| New consent, withdrawal on the site          | Recorded by the middleware, effective at once. The record waits in its outbox queue, then in its KV store, until core takes it |
| Declaration code and stores in the app       | Decided from the consent header and the app's database                                                                         |
| Policy changes, choices made in the portal   | Do not arrive until core is back                                                                                               |
| The privacy portal, the admin dashboard      | Down: they are core's                                                                                                          |
| Export and erasure requests                  | Cannot be filed in the portal; running ones finish in the app and are reported later                                           |
| A middleware isolate that never had a policy | Waits up to 2.5 seconds, then offers and allows nothing optional                                                               |

No request path of an app depends on core being reachable. Core depends on apps for nothing in
a request path either: handlers enqueue, and the queue consumer calls apps with retries (30
seconds, doubling up to an hour, 8 retries, then the dead-letter queue). Core consumes the
dead-letter queue into its database and offers each message again on its scheduled run until
it is taken. The admin dashboard shows how many messages wait and since when, and the same for
what the middleware and the app of each site report (`POST /v1/apps/{app}/waiting`).

Before the app has read a policy version from core for the first time, the SDK entitles
nothing from local state. For the party the consent header names, the middleware's decision
counts.

## Trust and keys

Every party has one Ed25519 signing key and publishes the public half. There are no shared
secrets.

| Party      | Secret                | Public keys at                                     | Signs                                                                |
| ---------- | --------------------- | -------------------------------------------------- | -------------------------------------------------------------------- |
| Core       | `SIGNING_KEY`         | `<core>/.well-known/jwks.json`                     | Calls to apps, user sessions, portal receipts, log checkpoints       |
| Middleware | `SIGNING_KEY`         | `<site>/.well-known/consentedge/gate-jwks.json`    | Gate tokens, consent tokens, the visitor and party cookies, receipts |
| App        | `SIGNING_KEY`         | `<site>/.well-known/jwks.json` (served by the SDK) | App tokens, identity tokens, identity assertions                     |
| Admin      | the identity provider | The configured issuer's key set                    | Cloudflare Access JWTs or OIDC ID tokens                             |

| Caller          | To                         | Credential                                                    | Checked by                  |
| --------------- | -------------------------- | ------------------------------------------------------------- | --------------------------- |
| App server      | Core `/v1/*`               | App token: EdDSA JWT, at most 5 minutes, `aud` core's origin  | `requireCaller("app")`      |
| Middleware      | Core `/v1/*`               | Gate token, the same rules                                    | `requireCaller("gate")`     |
| Middleware      | App                        | Consent token in `Consentedge-Consent`                        | The SDK                     |
| App             | Middleware                 | Identity assertion in `Consentedge-Identity`                  | The middleware              |
| Core            | App endpoints and webhooks | Request signature over method, URL and body                   | The SDK's `verify.ts`       |
| User            | Core `/user/api`           | The app's identity token, once, exchanged for a session token | `requireUser()`             |
| Administrator   | Core `/admin/api`          | Cloudflare Access JWT or OIDC ID token                        | `requireAdmin()`            |
| Privacy contact | Approval, rejection, setup | An administrator whose identity is the configured contact     | `src/policy/`, `src/admin/` |

Who trusts whom, and for what:

- **Core trusts an app** for the app's own parties and nothing else. An app asserts who a user
  is and what authority they hold; core checks the token, not memberships.
- **Core trusts a site's middleware** to have shown the consent page. It verifies the receipt
  and that the proof is consistent with the record. It cannot check that a person produced the
  interaction: whoever holds the middleware's key can make consents for that site.
- **An app cannot record consent.** Consent records have the origin `gate` or `core`. An app
  records withdrawals.
- **The middleware trusts the app for identity only.** It never trusts the app's response: it
  checks the processed declarations, the cookies and the scripts on every response.
- **The app trusts the middleware's consent header** after verifying it. A later withdrawal in
  the app's own records overrides the header.
- **Nobody trusts the repository or CI.** They talk to no one. A build deployed without the CLI
  shows up as drift at run time.
- **Approval is separated from content.** Anyone who can deploy the app can change what it
  serves, and any administrator can write a policy for a site without the SDK. Only the privacy
  contact approves, and only approved content is served to visitors.

Notes:

- The session token of the privacy portal is core's own, 15 minutes by default. It is not
  stored; reloading the portal ends the session.
- Core keeps no list of administrators. Access or the identity provider decides who is one.
  The privacy contact is an email address (matched against a verified `email` claim) or
  `sub:<subject>`. Any administrator can name the first contact; after that only the contact
  can name another. An app can have a contact of its own.
- The middleware rotates its key with `RETIRED_PUBLIC_KEYS`: a cookie signed with a retired key
  is accepted and signed again.
- Receipts do not expire. Core must still be able to read the key a receipt was signed with.

## Security

- **No shared secrets.** Every credential is a signature checked against a published key set.
- **Records carry no IP address, user agent or free text.** The event schema is strict. Workers
  logs are configured without invocation logs. The middleware logs event names and codes,
  never a URL, header, cookie or ID. Errors name paths, never received values.
- **The proof of consent** is the interaction on the consent page, not a client fingerprint. It
  records the class of a key, never the key.
- **Token replay.** Identity tokens and request signatures are accepted once, by `jti`. Token
  kinds are told apart by `typ`. Tokens live at most five minutes.
- **Headers at the border.** The middleware removes `Consentedge-Consent` from what a client
  sends, and the app's two response headers from what the browser gets.
- **The admin API** is closed unless its three sign-in variables are set, can be bound to one
  hostname (`ADMIN_HOSTNAME`), and refuses state-changing requests that a browser marks as
  cross-site or that do not carry JSON.
- **The dashboards** load nothing from other origins (content security policy, no referrer,
  no framing), set no cookie and use no browser storage. Tokens arrive in the URL fragment and
  are removed from the address bar at once. Policy text is rendered as a tree, never as markup.
- **The middleware's pages** treat policy Markdown as untrusted: unsafe link targets are
  dropped.
- **Key sets** are fetched over `https:` only (`http:` for the local machine), without
  redirects.
- **Tamper evidence.** The log is a hash chain. The scheduled run signs the log head and keeps
  the checkpoint in R2, outside the database. `GET /admin/api/log/verify` checks a stretch of
  the chain, the indexed columns against the event bodies, the archive anchors and the
  checkpoint.
- **Write limits.** The user API allows 60 recorded events per party and hour, and one open
  request per kind.
- **Tenancy.** An app, and the middleware in front of it, read and write only that app's
  parties and policy. An app with records cannot be deleted, so its slug cannot be taken over.

Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Plugins

Workers cannot load code at runtime. Plugins are selected by a build variable
(`CONSENTEDGE_PLUGINS`) and registered through a generated module
(`workers/core/src/plugins/plugins.generated.ts`). The interfaces are in
`@consentedge/plugin-api`.

| Extension point                                 | State                                                                                     |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Notifier                                        | Called by core through the queue. Built in: `core.notify-webhook`, off until it has a URL |
| Evidence export                                 | Called by core (`/admin/api/evidence`). Built in: `sdm`                                   |
| Plugin configuration                            | Stored and validated by core (`/admin/api/plugins`)                                       |
| Storage adapter                                 | Interface only. The `Store` interface in `workers/core/src/store/store.ts` is the seam    |
| Detection source, consent sync, dashboard panel | Interfaces only; nothing calls them                                                       |

Other seams in core: `createApp(deps)`, `handleQueue` and `runScheduled` take an injectable
`fetch`, queue `send` and clock.

## Deployment

`workers/core/wrangler.jsonc` is generic; a fork deploys without code changes.
`pnpm --filter @consentedge/core run deploy` runs `scripts/deploy.mjs`, which builds the
configuration of one deployment from `CONSENTEDGE_*` build variables, generates the plugin
module and runs `wrangler deploy`. It refuses to run without `CONSENTEDGE_D1_DATABASE_ID`: a
database Wrangler creates on its own has no jurisdiction, so the deployer creates it first.
Variables and secrets set on the Worker survive a deploy (`keep_vars`). Core migrates its own
schema at runtime. `workers/core/README.md` lists every variable.

The middleware and the example app have generic `wrangler.jsonc` files too: every deployment
value is a variable. They have no deploy script of their own. The root [README](README.md) has
the order of a deployment.

Nothing has been deployed yet. Core's deploy step is tested as far as
`wrangler deploy --dry-run`.

## Testing

| Layer                   | Where                         | How                                                                                                                                            |
| ----------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Protocol                | `packages/schema/test`        | Vitest in Node. Fixed vectors for every hash and digest                                                                                        |
| Core                    | `workers/core/test`           | Vitest in workerd (`@cloudflare/vitest-plugin`) against real local D1, KV, queues, R2 and the Durable Object. Apps and middlewares are played  |
| Dashboards              | `workers/core/dashboard/test` | Vitest in Node: logic, and components rendered on the server side                                                                              |
| Dashboards in a browser | `workers/core/e2e`            | Playwright against core under `wrangler dev`, with a stub for what lies outside core                                                           |
| Middleware              | `workers/gate/test`           | Vitest in workerd with real local KV and queue. Core and the app are small Workers written with the schema package                             |
| Middleware in a browser | `workers/gate/e2e`            | Playwright: the consent page, the proof it records, the page script, a withdrawal, a zone                                                      |
| SDK                     | `packages/sdk/test`           | Vitest in workerd against real local D1, KV, R2 and a queue. Core is played by a protocol double                                               |
| Analyzer, CLI           | `packages/*/test`             | Vitest in Node, on fixture projects: one overlay per kind of structural difference and per validity rule                                       |
| Example app             | `examples/app/test`           | The Worker alone in workerd, with the consent header signed as the middleware does; `consentedge check`                                        |
| Whole system            | `examples/app/e2e`            | Core, the middleware and the example app under `wrangler dev`, driven by Playwright in Chromium and the real CLI. See below for what is played |

Rules: no fakes for bindings, no mocks of crypto (WebCrypto with generated keys), and time is
injected where a test must decide it. A remote party may be played by a double that follows the
protocol. `pnpm test` runs everything but the browser suites; `pnpm test:e2e` runs those.

In the suite of the whole system the three Workers are the real ones. Around them:

- The admin sign-in is played by a small server that issues tokens as Cloudflare Access does.
- Core is reached through a forwarding server, so that a test can cut the line: closed
  connections, or a core that answers reads and takes no records.
- `wrangler dev` fires no cron trigger. The server calls the scheduled run of each Worker
  every five seconds.
- Two numbers are shorter than deployed. The middleware gives a record to its dead-letter
  queue after one retry, not twenty. Core accepts a validity of seconds
  (`MIN_VALIDITY_SECONDS`), so the two periods of a consent pass in a test.
- The mailer and the parcel service of the example do not exist: the app answers its own
  outbound requests.

## Known limitations

What is not built, or not sound yet. Collected from the code and the package READMEs, which
list more detail for each package.

### Not built

- **No deployment has been made.** Secrets, provisioning, custom domains, Access, the cron
  trigger and the middleware on real routes are untested on Cloudflare.
- **The cookie scan**, **detection for sites without the SDK**, **translation**, the
  **declaration catalogue** and its intake, and **IAB TCF**.
- **A site without the SDK** gets enforcement of cookies, scripts and hosts only. The
  middleware validates no route for it and knows no signed-in party. Its registration in core
  still asks for a key set URL.
- **The SDK knows the site's periods only after its first sync.** It reads the validity and
  the ask-again lead from core with every sync. Until then its `consentValidity` option, or
  the default, stands in.
- **Notification** of the privacy contact needs a notifier plugin with a configured URL. A
  fresh deployment notifies nobody. Overdue requests are not notified at all.
- **Consent-sync, detection, storage-adapter and dashboard-panel plugins** are interfaces only.
- **No rate limiting** on the protocol API or on the middleware's report paths. Only the user
  API has a write budget.
- **Waiting records** are shown as counts and ages only. The admin dashboard has no list of
  the single messages core holds, and no way to drop one by hand.
- **No live view of what an app holds of a party.** The portal shows the guidance of the
  policy, not the party's holdings; an export contains them.
- **Admin dashboard:** no views for plugins or evidence exports; no
  redirect to an OpenID Connect provider, only the hand-over of an ID token in the URL
  fragment; findings can be dismissed but have no status, no expiry and no catalogue lookup.
- **One language per policy.** The middleware's own texts exist in English and German.
- **Routers other than Hono** are not read by the analyzer: such an app gets one route,
  `ALL /*`.
- **Publishing the packages.** They export TypeScript source and have no build.

### Not sound yet

- **Erasure does not remove consent records.** A completed erasure of everything ends the
  party's grants and core deletes its proofs, and those of a visitor a merge linked. The events
  stay in the hash-chained log, because removing an entry breaks the chain. They hold the
  opaque ID, choices and hashes. The app's copy stays too.
- **A consent proves consistency, not a person.** A choice is taken only with the token of a
  consent page the middleware served to a navigation, once, and not for a press dated before
  the page was served. Core checks that the trace, the button and the record fit and that the
  site's middleware signed them. A middleware operator, or a script on the site's origin that
  opens the consent page and reads its token, can still produce a consent.
- **A record the middleware made waits for core in three places, one after the other:** the
  outbox queue (20 retries over about three hours), the dead-letter queue, and the `HELD` KV
  namespace, from which the scheduled run offers it again until core takes it. The party's
  choice stays in effect all that time. Two gaps remain. A dead letter that cannot be written
  to KV is retried 100 times and is lost after that, or when the queue's retention ends. And
  the state of a signed-in party that the middleware computed itself is kept in the cache for
  30 days after the party's last request: a party that stays away longer while its record
  still waits gets core's older state back until the record arrives. A record core refuses for
  good is different: the state computed from it is dropped at once.
- **A message core could not deliver waits in its database** until the scheduled run has
  delivered it. Two gaps remain. A dead letter that cannot be written to the database is
  retried 100 times and is lost after that, or when the queue's retention ends. And a waiting
  message names the parties it is about (a `sync.poke`, a `request.created`), also after an
  erasure, until it is delivered.
- **Deletion tasks outlive the erasure they belong to.** A task keeps the party's ID and the
  reference after it is done, and a completed erasure of everything does not remove it. A task
  that arrives for an erasure core has already completed is stored and does not open the
  request again.
- **Counts of findings and drift live in isolate memory** in the middleware. An isolate that
  is evicted before its next request loses unsent counts.
- **Enqueueing is not transactional with the database write** in core. A queue failure after a
  write loses a webhook or a notification; apps catch up at the next sync, and the scheduled
  run announces a version in force again.
- **The page script does not cover** `sessionStorage`, IndexedDB, or cookies set in frames of
  other origins. A script added at run time is stopped only by the Content-Security-Policy, and
  only in `enforce` mode. Sites start in report-only mode.
- **A signed-in party's first request** after sign-in is decided with nothing optional
  entitled; its state arrives after that response. What core records without the middleware
  (the privacy portal, events of the app) reaches it at once by a signed poke; if the poke is
  lost, at the next renewal, within five minutes.
- **A required declaration of a zone and a party that is never asked.** Such a declaration
  counts once it was presented. A member of an organisation who may not consent, and a
  signed-in party whose state the middleware does not hold yet, are not shown the consent
  page. Their API requests inside the zone that need the declaration are refused; their pages
  are forwarded.
- **Used page tokens are kept in KV,** which is eventually consistent: two posts of one token
  that arrive within moments at different places can both pass.
- **Reports from browsers are unverified.** Content-Security-Policy reports are taken without a
  session. They are bounded (per isolate and minute in the middleware, per app and source in
  core) and kept apart by source, but an invented host can still appear among them.
- **A change of a variable value asks every party again.** The new values make a new policy
  version, and a new version is asked for again.
- **The middleware's keys and the app's own zone.** The SDK reads the middleware's key set from
  the site. A Worker's request to its own zone may not pass through the middleware; then the
  keys must be given to the SDK as an option.
- **Labels name declarations, not people.** The SDK checks that the current party is entitled
  to the labels of a response. It cannot tell whose data a value is.
- **Label checks have gaps in the types.** Opening a labelled value and stores without a
  schema are checked at run time only. Inside declaration code values are plain; the analyzer
  reports a label dropped at `console.*`, and does not check that an outbound host matches the
  declaration's hosts.
- **The analyzer does not follow everything, and says so for most of it.** It follows setters,
  the value a promise rejects with, a router's error handler and `c.var`, and a
  `declaration(id)` kept in a variable. A call it cannot follow becomes an unlabelled node, a
  value thrown out of its handler is reported, an assignment into an object it cannot find
  again is reported (`untracked_write`), and a function no entry reaches that calls the SDK,
  reads the request or the environment, calls `fetch` or logs is reported (`unreached_code`),
  so the check fails closed for those. One way is still silent: a library's method that keeps
  what it is given (`made.items.push(x)`) on an object the analysis did not see being made is
  followed through the variable the call names only; read through another name, the data has
  no edge. A promise kept in a variable and handled later is not connected to its handler;
  its rejection is reported as thrown. Flow inside a function is not ordered, and all
  instances of a class count as one object, so the graph can hold an edge the code never
  takes.
- **The party's IDs are plain strings.** With the `identity` option a route that uses them
  lists that declaration and the response states it, but the SDK's types do not carry the label
  on the IDs.
- **Withdrawal deletes by declaration, not by row label.** The data of every declaration that
  depends on the withdrawn one goes too, also values that were not derived from it.
- **Every `env.<NAME>` counts as a read around the SDK** for the analyzer, plain configuration
  variables included.
- **Moving or renaming a function changes node IDs,** so it shows as a structural difference.
- **The app cannot set cookies or storage through the SDK.** It sets them itself, and only the
  middleware enforces the patterns.
- **Archived log entries stay in D1.** The archive is a verified copy, not relief from D1's
  size limit.
- **Log checkpoints** do not show entries removed after the last checkpoint, and whoever holds
  the database, the bucket and the signing key can forge all of it.
- **A version in force cannot be withdrawn.** A wrong approval is corrected by new content.
  An approved version that still waits for its date can be taken back.
- **An app with records cannot be removed at all.**
- **An R2 export** lists keys, sizes and upload times, not contents.
- **Record search by declaration** in the admin API is an unindexed scan.
- **The rights texts** in the middleware are general statements by jurisdiction, and core
  ships none. Neither is legal advice.

### Not tested

- Real time: retention sweeps, versions that come into force at a later date and overdue
  deadlines are covered by tests with an injected clock only. Asking again and the expiry of
  a consent also run in a browser against the three Workers, with a validity of 90 seconds
  instead of months.
- Cron triggers. Every scheduled run in a test is called by the test or its server.
- In the whole system: a zone entered by a member of an organisation, a merge prompt inside a
  zone, a merge or a withdrawal held while core is away, and the dead-letter paths of core
  and of the SDK. These are covered in each package's own tests, against doubles.
- Global Privacy Control, jurisdictions other than the fixed test location, German, and
  Content-Security-Policy `enforce` mode are covered in workerd, not in a browser.
- Core's performance figures in its README were measured before this model and not again.
- Append contention across isolates, and the path after 24 collisions in a row.
- A plugin from an external package built in through `CONSENTEDGE_PLUGINS`.
- Accessibility with an automated checker or a screen reader.
- The example app's sign-in is a stub.
