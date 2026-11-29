# Architecture

How consentedge is built, as the code stands. The wire format is in [PROTOCOL.md](PROTOCOL.md);
this document says which component does what, where state lives, and how the main flows run.
Comments in the code cite sections of this document as "architecture, …".

## Components

```mermaid
flowchart LR
  subgraph repo["App repository"]
    decl["privacy/ declarations"]
    cli["CLI: check, build, push"]
  end
  subgraph appw["App Worker"]
    sdk["SDK"]
    appdb[("App D1: events, grants, outbox")]
  end
  subgraph corew["Core Worker"]
    api["Protocol API /v1"]
    admin["Admin API and dashboard"]
    user["User API and dashboard"]
    coredb[("D1: log, grants, digests, policy")]
    queue[["Queue: webhooks, hand-over"]]
    r2[("R2: archive, checkpoint")]
  end
  decl --> cli
  cli -- "manifest (CI token)" --> api
  cli -- "generated module" --> sdk
  sdk <--> appdb
  sdk -- "events, sync (app token)" --> api
  queue -- "signed webhooks, /export, /erase" --> sdk
  api <--> coredb
  admin <--> coredb
  user <--> coredb
  api --> queue
  user --> queue
  corew --> r2
  browser["User's browser"] -- "identity token" --> user
  contact["Privacy contact"] -- "Access or OIDC" --> admin
```

| Component   | Package                    | Role                                                                                                                                                         |
| ----------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Schema      | `@consentedge/schema`      | The protocol as types, Valibot schemas and pure functions. Every other package takes the protocol from here                                                  |
| Core        | `@consentedge/core`        | One Worker per deployment: the event log, grants, digests, manifests, policy versions, requests; the protocol API; the admin and user APIs and dashboards    |
| SDK         | `@consentedge/sdk`         | Runs inside an app's Worker. Keeps the app's copy of its subjects' events in the app's own D1, decides entitlements locally, talks to core in the background |
| CLI         | `@consentedge/cli`         | Compiles `privacy/` into a manifest, judges the tier of a change, generates the module the SDK reads, submits the manifest from CI                           |
| Plugin API  | `@consentedge/plugin-api`  | Extension interfaces and the build-time registry                                                                                                             |
| Flow        | `@consentedge/flow`        | A prototype of a data-flow framework. Nothing depends on it                                                                                                  |
| Example app | `@consentedge/example-app` | A Worker integrated with the SDK, and the end-to-end tests of the whole system                                                                               |

There are two ways to put consentedge in front of data processing:

- **Integrated mode.** The app embeds the SDK and declares its purposes in its repository. This
  is what exists.
- **Gate mode.** Edge middleware in front of an origin that cannot embed the SDK, working from
  entitlement tokens and device subjects. The protocol reserves the origin `gate`, device
  subjects, the entitlement token and its header for it. No gate is built; `workers/gate` does
  not exist.

Core serves both dashboards as separate route trees: `/admin/` with `/admin/api`, and `/user/`
with `/user/api`. Each has its own authentication. They are static single-page apps (Svelte 5)
served through the assets binding.

### Inside core

| Path in `workers/core/src` | Concern                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| `index.ts`, `app.ts`       | Entry points (`fetch`, `queue`, `scheduled`), Durable Object exports, route assembly        |
| `http/`                    | Protocol header, problem documents, input parsing, `withStore()`                            |
| `auth/`                    | `requireApp()`, `requireCi()`, `requireAdmin()`, `requireUser()`; key-set cache; core's key |
| `routes/`                  | One module per group of endpoints                                                           |
| `events/`                  | Intake screening and `planAppend`, which computes every row an append writes                |
| `entitlements/`            | Decisions and prompts from stored state                                                     |
| `policy/`                  | Document outlines, template variables, assembly, submission, lifecycle, publish lock        |
| `requests/`                | Data-subject requests                                                                       |
| `webhooks/`, `queue.ts`    | Queue messages, signed calls to apps, the consumer                                          |
| `scheduled.ts`             | The scheduled jobs                                                                          |
| `log/`, `archive/`         | The hash chain, signed checkpoints, log segments in R2                                      |
| `plugins/`                 | The plugin registry of the build, the built-in evidence export                              |
| `store/`                   | The only place that touches D1. `Store` interface, D1 implementation, migration             |

### Inside the SDK

Request-path code (`record.ts`, `entitlements.ts`, `guard.ts`, `prompts.ts`, `storage.ts`,
`input.ts`, `identity.ts`) reads and writes the app's D1 only. `core-client.ts` is the only
module that sends requests to core, and only the background code (`sync.ts`, `outbox.ts`,
`requests.ts`, `maintenance.ts`) and the webhook handler use it. `packages/sdk/test/offline.test.ts`
counts core's requests to hold that line.

## Storage

### Core

One D1 database per deployment. Access only inside `workers/core/src/store/`, enforced by a
boundary check in lint (`scripts/check-store-boundary.mjs` and an oxlint rule).

| Table                | Content                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| `apps`               | Slug, JWKS URL, endpoint base URL, CI trust rules                                                |
| `manifests`          | Manifest by hash, declared and minimum tier, submission and publication time                     |
| `purposes`           | Every purpose an app ever declared, with the manifest that declared it first                     |
| `sections`           | Section text by hash, with owner; `source` for a text rendered from a template                   |
| `section_placements` | Where deployer and catalogue sections go in a document                                           |
| `policy_versions`    | The version object, state, tier, document revision, approval, announcement mark                  |
| `events`             | The log: position, event ID, app, the event as canonical JSON, previous and own entry hash       |
| `grants`             | Deciding event per app, subject and purpose                                                      |
| `digests`            | Subject digest per app and bucket                                                                |
| `digest_buckets`     | Bucket digest per app                                                                            |
| `requests`           | Data-subject requests: deadline, status, the app's ID, the two event IDs                         |
| `settings`           | Deployment settings: privacy contact, locales, regions, template variables, plugin configuration |
| `purpose_settings`   | Which purposes the deployment enabled                                                            |
| `seen_tokens`        | IDs of identity tokens already used, until they expire                                           |
| `write_budgets`      | Events recorded per subject and hour through the user API                                        |
| `archive_segments`   | Stretches of the log written to R2, with their anchor hashes                                     |

Other bindings:

| Binding                          | Kind            | Use                                                                           |
| -------------------------------- | --------------- | ----------------------------------------------------------------------------- |
| `MIGRATION_LOCK`, `PUBLISH_LOCK` | Durable Objects | Migration lock, publish lock: one schema migration, one publication at a time |
| `CACHE`                          | KV              | Caches only: key sets of apps and issuers, plugin caches. Never records       |
| `WEBHOOK_QUEUE`, `WEBHOOK_DLQ`   | Queues          | Webhook delivery and request hand-over, with a dead-letter queue              |
| `ARCHIVE`                        | R2              | Archive of old events (log segments) and the signed log checkpoint            |
| `ASSETS`                         | Static assets   | The two dashboards                                                            |

How the store works:

- **The log is one hash chain for the deployment.** Each entry names the previous entry's hash.
  Positions are explicit and consecutive. An append reads a snapshot, plans every row
  (`planAppend`, pure) and writes them in one D1 batch, which is a transaction. If another
  writer appended in between, the insert collides on the position and the append is planned
  again (up to 24 times, then 429 with `Retry-After`).
- **Grants and digests are kept current on write.** Sync reads never look at events: the root
  is 256 rows, a bucket one index range.
- **A stored grant holds the deciding event**, not the verdict. Whether it is for the current
  revision is decided when reading.
- **Lifecycle changes are compare-and-set.** A policy version or request changes only if it is
  still in the expected state.
- **The schema migrates at runtime.** The first request of an isolate asks the database for its
  newest applied migration. If the build carries newer ones, the `MigrationLock` Durable Object
  applies them, one transaction each. There is no deploy step for the database. A migration
  must therefore work with the previous deployment's code: add first, remove in a later
  release.

### App (SDK)

The SDK keeps its tables in the app's own D1 database under a prefix (default `consentedge_`)
and creates them itself: `events`, `grants`, `digests`, `buckets`, `dirty`, `outbox`,
`versions`, `meta`, `documents`, `policies`, `deletions`, `requests`, `seen`, `announced`,
`migrations`. `packages/sdk/README.md` describes each. The SDK never touches the app's own
tables; it calls back into the app when data has to be deleted, exported or erased.

## Flows

### Policy change

```mermaid
sequenceDiagram
  participant Dev as Author
  participant CI
  participant Core
  participant PC as Privacy contact
  participant App
  Dev->>CI: pull request that changes privacy/
  CI->>Core: GET manifests/base
  CI-->>Dev: check: minimum tier against declared tier
  Dev->>CI: merge
  CI->>Core: POST manifests (manifest, sections, tier)
  Core-->>CI: pending policy versions
  PC->>Core: approve each version
  Note over Core: scheduled run, at effectiveAt
  Core->>Core: publish the batch in one transaction
  Core-)App: policy.published (queue)
  App->>Core: GET manifests/current, policy-versions
  Note over App: prompts at the next sign-in follow the tier
```

1. The author changes `privacy/`, sets the tier in `privacy/consentedge.yaml` and rebuilds the
   generated module. `consentedge check` in the pull request compares with the base core will
   use and fails on a tier that is too low or a violated revision rule.
2. After the merge `consentedge push` submits the manifest with the section texts. Core
   validates, computes the minimum tier again, assembles one policy version per document,
   locale and region, and stores them as `pending`. The app's other pending versions are
   rejected as superseded.
3. The privacy contact approves each version in the admin dashboard. Every version needs
   approval, editorial ones too.
4. The scheduled run publishes each batch whose versions are all approved and whose effective
   date has come, behind the publish lock, in one transaction: the versions become
   `published`, the manifest comes into force, and purposes without a setting get one (required
   on, optional off).
5. Core enqueues `policy.published` for every published version not yet announced. The app
   stores the version and reads the manifest. An app that missed the webhook reads the same
   from `GET …/policy-versions` at its next sync.

Deployer sections change without a manifest: the privacy contact assembles new pending
versions in the admin dashboard from the base manifest and the sections as they are.

### Consent in an integrated app

1. At sign-in the app asks the SDK for `pendingPrompts`. The answer comes from the app's
   database, with the section text compiled into the app.
2. The user answers. `grant` (or `withdraw`, `object`, `accept`, `noticeShown`) writes the
   event, the derived grant, the outbox entry and, if a purpose ended, a deletion order in one
   D1 batch. It takes effect at once.
3. `guard`, `middleware`, `entitled` and the storage checks decide from the same database with
   the schema package's `entitled`.
4. The scheduled run delivers the outbox to `POST /v1/events`. Core screens each event, appends
   the accepted ones to the log and updates grants and digests. An event core refuses for a
   reason that may pass is offered again; one refused for good leaves the app's digests, and a
   refused consent stops counting.
5. The same run syncs: roots, buckets, subjects, then events in both directions.

### Withdrawal

- **In the app.** `withdraw` or `object` is recorded as above. The deletion order is processed
  by the scheduled run: the purpose's `deletion` callback gets the store items kept for that
  purpose alone and those it shares. The order stays pending until the callback returns.
- **In core's user dashboard.** Core records the event with origin `core` and enqueues
  `sync.poke` for the subject. The app exchanges that subject, the purpose is off, and the
  deletion order is written and processed as above. Without the webhook the next scheduled
  sync finds the event.

A consent within the skew window after a withdrawal would not count (protocol §6). The SDK and
core's user API refuse to record one and say from when it is possible.

### Data-subject request

```mermaid
sequenceDiagram
  participant U as User dashboard
  participant Core
  participant Q as Queue
  participant App
  U->>Core: POST /user/api/requests
  Core->>Core: record request_export or request_erasure, deadline one month
  Core->>Q: hand-over, request.created
  Q->>App: POST /export or /erase (signed)
  App-->>Q: { id }
  App->>App: run store callbacks, deliver export
  App->>Core: POST /v1/requests/{id}/status
  Core->>Core: record request_completed
  U->>Core: GET /user/api/requests/{id}
  Core->>App: GET /requests/{id} (signed)
  App-->>Core: status, download link
  Core-->>U: status, download link
```

Core does not hold the app's data, so it cannot fulfil a request itself. It records the
request, tracks the deadline, hands the work to the app and records the completion. Completion
reaches core by the app's report or by core's own poll (scheduled, and when the user reads the
request). The download link is the app's; core passes it on and does not store it. An app
without a base URL leaves its requests pending; the deployer fulfils them and marks them
complete in the admin dashboard. An erasure fails before erasing anything if a store it must
reach has no `erase` callback. Erasure does not delete the consent records themselves.

## Availability

No request path of an app depends on core being reachable.

| While core is down                          | What happens                                                                               |
| ------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Entitlement checks, guards, prompts         | Answered from the app's database, unchanged                                                |
| New consent, withdrawal, acceptance         | Recorded locally, effective at once, queued in the outbox                                  |
| Storage checks, input filter, identity link | Work; the dashboard link leads to core, which is down                                      |
| Policy changes, withdrawals made at core    | Do not arrive until core is back                                                           |
| Export and erasure requests                 | Cannot be filed (the user dashboard is core's); running ones finish and are reported later |

When core returns, the next scheduled run flushes the outbox and syncs.

The app may not run on stale state for ever. Only a complete sync sets the reconciliation time.
Once it is older than the reconciliation limit (seven days by default), the SDK decides every
`consent` purpose `reconciliation_overdue`; the other instruments continue. Before the first
sync nothing is known to be published, and every purpose is `purpose_unknown`.

Core depends on apps for nothing in a request path either: handlers enqueue, and the queue
consumer calls apps with retries (30 seconds, doubling up to an hour, 8 retries, then the
dead-letter queue).

## Authentication

| Caller          | To                         | Credential                                                    | Checked by                              |
| --------------- | -------------------------- | ------------------------------------------------------------- | --------------------------------------- |
| App server      | Core `/v1/*`               | App token: EdDSA JWT, at most 5 minutes, `aud` core's origin  | `requireApp()`                          |
| CI              | Core manifest routes       | GitHub Actions OIDC token and the app's trust rules           | `requireCi()`                           |
| Core            | App endpoints and webhooks | Request signature over method, URL and body                   | The SDK's `verify.ts`                   |
| User            | Core `/user/api`           | The app's identity token, once, exchanged for a session token | `requireUser()`                         |
| Administrator   | Core `/admin/api`          | Cloudflare Access JWT or OIDC ID token                        | `requireAdmin()`                        |
| Privacy contact | Approval, assembly, setup  | An administrator whose identity is the configured contact     | `src/policy/lifecycle.ts`, `src/admin/` |

Notes:

- CI needs a full rule match (repository, ref, environment) to submit and only a repository
  match to read, because a pull request's job runs on `refs/pull/…`.
- The session token is core's own (`consentedge-session+jwt`, 15 minutes by default). It is
  not stored; reloading the dashboard ends the session.
- Core keeps no list of administrators. Access or the identity provider decides who is one.
  The privacy contact is an email address (matched against a verified `email` claim) or
  `sub:<subject>`. Any administrator can name the first contact; after that only the contact
  can name another.
- Authority scopes in an identity token are the app's assertion. Core does not verify
  memberships.

## Security

- **No shared secrets.** Every credential is a signature checked against a published key set.
  Core's signing key is the only secret it holds; an app's signing key is the only one the SDK
  needs.
- **Records carry no IP address, user agent or free text.** The event schema is strict. Workers
  logs are configured without invocation logs. Errors name paths, never received values.
- **Token replay.** Identity tokens and request signatures are accepted once, by `jti`. Token
  kinds are told apart by `typ`.
- **The admin API** is closed unless its three sign-in variables are set, can be bound to one
  hostname (`ADMIN_HOSTNAME`), and refuses state-changing requests that a browser marks as
  cross-site or that do not carry JSON.
- **The dashboards** load nothing from other origins (content security policy, no referrer,
  no framing), set no cookie and use no browser storage. Tokens arrive in the URL fragment and
  are removed from the address bar at once. Section text is rendered as a tree, never as markup.
- **Key sets** are fetched over `https:` only (`http:` for the local machine), without
  redirects, capped at 64 KiB and 32 keys.
- **Approval is separated from submission.** CI can create pending versions; only the privacy
  contact can approve, and a batch is published whole or not at all.
- **Tamper evidence.** The log is a hash chain. The scheduled run signs the log head and keeps
  the checkpoint in R2, outside the database. `GET /admin/api/log/verify` checks a stretch of
  the chain, the indexed columns against the event bodies, the archive anchors and the
  checkpoint.
- **Write limits.** The user API allows 60 recorded events per subject and hour, one open
  request per kind, and one notice record per policy version.
- **Tenancy.** An app reads and writes only its own subjects and purposes. Device subjects are
  kept per calling app. An app with records cannot be deleted, so its slug cannot be taken
  over.

Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Plugins

Workers cannot load code at runtime, so plugins are selected by a build variable
(`CONSENTEDGE_PLUGINS`) and registered through a generated module
(`workers/core/src/plugins/plugins.generated.ts`). The interfaces are in
`@consentedge/plugin-api`.

| Extension point                                           | State                                                                                  |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Evidence export                                           | Called by core (`/admin/api/evidence`). Built in: `sdm`                                |
| Plugin configuration                                      | Stored and validated by core (`/admin/api/plugins`)                                    |
| Storage adapter                                           | Interface only. The `Store` interface in `workers/core/src/store/store.ts` is the seam |
| Detection source, notifier, consent sync, dashboard panel | Interfaces only; nothing calls them                                                    |

Other seams in core: `createApp(deps)`, `handleQueue` and `runScheduled` take an injectable
`fetch`, queue `send` and clock. In the SDK the app extends by callbacks: `deletion`,
`retention`, `stores`, `deliverExport`, `onRequestCreated`, `onError`.

## Deployment

`workers/core/wrangler.jsonc` is generic; a fork deploys without code changes.
`pnpm --filter @consentedge/core run deploy` runs `scripts/deploy.mjs`, which builds the
configuration of one deployment from `CONSENTEDGE_*` build variables, generates the plugin
module and runs `wrangler deploy`. It refuses to run without `CONSENTEDGE_D1_DATABASE_ID`: a
database Wrangler creates on its own has no jurisdiction, so the deployer creates it first.
Variables and secrets set on the Worker survive a deploy (`keep_vars`). Core migrates its own
schema at runtime. The root [README](README.md) lists what to configure;
`workers/core/README.md` lists every variable.

Nothing has been deployed yet. The deploy step is tested as far as `wrangler deploy --dry-run`.

## Testing

| Layer                   | Where                            | How                                                                                                                                                                                          |
| ----------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Protocol                | `packages/schema/test`           | Vitest in Node. Fixed vectors for every hash and digest                                                                                                                                      |
| Core                    | `workers/core/test`              | Vitest in workerd (`@cloudflare/vitest-plugin`) against real local D1, KV, queues, R2 and Durable Objects. The network outside core is answered by test apps and issuers with generated keys |
| Dashboards              | `workers/core/dashboard/test`    | Vitest in Node: logic, and components rendered on the server side                                                                                                                            |
| Dashboards in a browser | `workers/core/e2e`               | Playwright against core under `wrangler dev`, with a stub for what lies outside core                                                                                                         |
| SDK                     | `packages/sdk/test`              | Vitest in workerd against real local D1. Core is played by a protocol double built from the schema package                                                                                   |
| CLI                     | `packages/cli/test`              | Every command in process, on real git repositories and local HTTP servers                                                                                                                    |
| Example app             | `examples/app/test`, `test-node` | The Worker alone in workerd; the build check                                                                                                                                                 |
| Whole system            | `examples/app/e2e`               | Core and the example app under `wrangler dev`, the real CLI as a process, core really stopped and started. Only the two identity providers are played                                        |

Rules: no fakes for bindings, no mocks of crypto (WebCrypto with generated keys), and time is
injected where a test must decide it. `pnpm test` runs everything but the two end-to-end
suites; `pnpm test:e2e` runs those.

## Rule labels in comments

Comments and test names carry short labels such as "legal rule C9". Each names one rule the
code enforces. This table is the key to those labels. It says what the code does, not what any
law requires.

| Label | What the code does                                                                                   |
| ----- | ---------------------------------------------------------------------------------------------------- |
| C2    | Events hold no IP address or user agent; devices are known by a pseudonymous ID                      |
| C3    | A consent event names the section and policy version it was given against, and every version is kept |
| C4    | Consent is asked per purpose, never for a document                                                   |
| C5    | Withdrawing is possible wherever granting is, with one action, and applies locally at once           |
| C6    | Data stored only for a purpose that ended is deleted (deletion orders and callbacks)                 |
| C7    | The reconciliation limit: consent purposes stop when the app has not synced for too long             |
| C8    | A grant is valid for one revision of its purpose                                                     |
| C9    | Nobody consents for another person; an organisation's administrator cannot consent for a member      |
| N1    | Every deployment has a privacy notice document                                                       |
| N2    | The privacy notice is shown (`notice_shown`), never accepted                                         |
| N3    | Purpose, retention and recipients can be shown next to a form field (`fieldNotices`)                 |
| N5    | A public notice page for people who are not users (`GET /notice/{app}`)                              |
| T1    | Documents are accepted by an explicit act; reading or silence records nothing                        |
| T6    | An organisation's data can be exported                                                               |
| R1    | A data-subject request has a deadline of one calendar month and is tracked against it                |
| R2    | The record of processing activities is generated from the declarations (`GET /admin/api/ropa`)       |
| R3    | Every stored data item names a purpose, and retention is enforced by a sweep                         |
| R4    | Derived stores keyed by a subject are covered by erasure                                             |

## Known limitations

What is not built, or not sound yet. Checked against the code at the time of writing.

### Not built

- **No deployment has been made.** Secrets, provisioning, custom domains, Access and the cron
  trigger on Cloudflare are untested beyond `wrangler deploy --dry-run`.
- **The gate** and everything only it would use: device subjects are not recorded by the SDK,
  nothing consumes entitlement tokens, device events are never joined to persons.
- **Detection**, and the notifier, consent-sync, storage-adapter and dashboard-panel plugins:
  interfaces only. Nobody is notified of pending versions or overdue requests.
- **No rate limiting** on the protocol API. Only the user API has a write budget.
- **The dead-letter queue** has no consumer and no view.
- **Admin dashboard:** no views for plugins, plugin configuration or evidence exports; no
  inputs for a trust rule's `repositoryId` and `ownerId` (the API takes them); no redirect to
  an OpenID Connect provider, only the hand-over of an ID token in the URL fragment.
- **Publishing the packages.** They export TypeScript source. The schema package needs a build,
  or the CLI a bundle, before either can be installed from a registry.
- **The flow framework** is a prototype with a small D1 surface; see `packages/flow/FINDINGS.md`.

### Not sound yet

- **Organisation-owned consent purposes.** `entitled()` asks for the consent of the
  organisation and of the person acting within it. Core's user API forbids a person to consent
  to a purpose whose data belongs to an organisation, and the SDK does not check the owner
  when recording. The example app avoids such a purpose.
- **Archived log entries stay in D1.** Sync, idempotency and the recomputation of grants read a
  subject's complete events from the database. The archive is a verified copy, not relief from
  D1's size limit (near 8 million events at the measured size).
- **Log checkpoints** do not show entries removed after the last checkpoint, and whoever holds
  the database, the bucket and the signing key can forge all of it.
- **Core does not recompute stored grants** when `SKEW_WINDOW_SECONDS` changes. They keep the
  old window until the subject's next event. The SDK does recompute.
- **A purpose switch reaches other isolates of an app late**, by up to the SDK's 30-second
  cache after the poke or sync.
- **Enqueueing is not transactional with the database write.** A queue failure after a write
  loses a webhook; apps catch up at the next sync. A hand-over that was not enqueued leaves the
  request pending until the scheduled run hands it over again.
- **Template variables are resolved twice.** The CLI resolves `{{…}}` at compile time from the
  app's `variables`; core resolves again at assembly from the deployment's. The two grammars
  differ, and which side should own app sections is undecided.
- **`effectiveAt` can lie before the approval.** A submission without a date takes the moment
  of submission and is published when it is approved later.
- **A breaking change leaves the data stored under the outdated consent in place.** Only
  withdrawal, objection and a consent core rejected trigger deletion.
- **An objection cannot be taken back** in the user API or the dashboard.
- **Non-users' objections** are a contact address on the public notice page. Core records
  nothing for them.
- **Request events an app submits are not tracked as requests.** Only requests filed in the
  user API get a row core follows.
- **Exports are not checked for missing `export` callbacks.** Only erasure is strict.
- **One purpose, one section.** The manifest cannot hold two language variants of one
  purpose's text. A locale or region that is dropped keeps its last published version as "in
  force".
- **Approved versions cannot be withdrawn.** A wrong approval is corrected by a new submission.
- **An app with records cannot be removed at all.** There is no supervised removal.
- **`check --base` and `--base-ref`** do not know the revision history of removed purposes.
  Core checks again at `push`.
- **`stored_without_retention` is a warning**, so `check` passes a purpose that stores data
  without a retention.
- **The SDK's storage wrapper checks what the caller declares**, not what the SQL does.
- **Request signatures are verified against `request.url`.** An app behind a proxy that
  rewrites the URL has no option to name its public URL.
- **Bucket digests in the SDK** can be one step behind after two overlapping runs. The effect
  is one superfluous or late exchange, never a wrong grant.
- **CI read access is wide.** Any workflow in a trusted repository, on any ref, can read the
  published and base manifest and the versions in force.

### Not tested

- Real time: the end-to-end suite uses an effective date a few seconds ahead. Retention sweeps,
  the reconciliation limit and overdue deadlines are covered by unit tests with an injected
  clock only.
- The user dashboard is not driven in a browser against the example app, only against core's
  stub app.
- The CLI's unit tests use local HTTP servers; its run against the real core is the end-to-end
  suite only.
- The `StoreBusyError` path (24 collisions in a row) and append contention across isolates.
- A plugin from an external package built in through `CONSENTEDGE_PLUGINS`.
- Accessibility with an automated checker or a screen reader; dark mode and narrow widths by
  review.
- The example app's sign-in is a stub, and its own tables are created at first use, not by
  migrations.
