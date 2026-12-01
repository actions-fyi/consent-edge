# @consentedge/core

The core Worker: it holds the policy versions, the event log with the proofs of consent beside
it, the digests, the middleware's reports, the data-subject requests and the deletion tasks of
a deployment, and answers the protocol's API. Hono for routing, Drizzle on D1 for storage, Valibot for validation.
Every protocol type, route, hash and digest comes from `@consentedge/schema`.

An app owns its policy: a `PRIVACY.md` it serves. The middleware in front of the app reports
what it read; core keeps every content it has seen as a numbered version, the privacy contact
approves it, and it comes into force. Nothing connects a repository to core. A site without the
SDK has its policy written through the admin API, in the same format.

Built: storage and runtime migration; authentication of app servers, middlewares, administrators
and users; policy versions with their lifecycle; consents with receipt and proof verification;
consent state; identity merge; findings, drift and Content-Security-Policy reports; event intake
and sync; the admin API and the user API (JSON); data-subject requests; deletion tasks, and
erasure that completes only when they are done; the two periods of a site (validity and
ask-again lead); webhook delivery and notifications through the queue; a consumer of core's
own dead-letter queue, with retry from the scheduled run; waiting reports of the middleware
and the apps; a verified copy of old log entries in R2; plugin registration; the deploy step. The two dashboards in `dashboard/` are described in `dashboard/README.md`. See
"Limits" at the end for what is missing.

How core fits into the system is in [ARCHITECTURE.md](../../ARCHITECTURE.md); what it speaks is in
[PROTOCOL.md](../../PROTOCOL.md). Comments cite it as "protocol §N".

## Commands

```sh
pnpm --filter @consentedge/core build        # the two dashboards, into dist/client
pnpm --filter @consentedge/core typecheck    # wrangler types, tsgo (Worker, then e2e), svelte-check
pnpm --filter @consentedge/core test         # builds; Worker tests in workerd; dashboard tests in Node
pnpm --filter @consentedge/core exec vitest run   # the Worker tests only
pnpm --filter @consentedge/core test:e2e     # Playwright against the Worker under wrangler dev
pnpm --filter @consentedge/core bench        # measurements; BENCH_SUBJECTS=100000 by default
pnpm --filter @consentedge/core db:generate  # after changing src/store/schema.ts
pnpm --filter @consentedge/core dev
pnpm --filter @consentedge/core run deploy   # needs CONSENTEDGE_D1_DATABASE_ID; see "Deployment"
```

## Layout

| Path                            | What it is                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `src/index.ts`                  | Entry point: `fetch`, `queue`, `scheduled`, and the Durable Object export                                                |
| `src/app.ts`, `src/deps.ts`     | `createApp(deps?)` assembles the Hono app from route modules; `defaultDeps()`                                            |
| `src/env.ts`, `src/config.ts`   | `CoreEnv` (bindings and per-request variables), `Deps` (injectable `fetch`, `send`, clock), `CoreConfig`                 |
| `src/http/`                     | Protocol header, problem documents, error handlers, input parsing, `context()` and `withStore()`                         |
| `src/auth/`                     | `requireCaller("app" \| "gate")`, `requireAdmin()`, `requireUser()`; OIDC verification; key-set cache; core's key        |
| `src/routes/`                   | One module per group of endpoints: `events`, `sync`, `policy`, `consents`, `reports`, `deletion`, `admin`, `user`, …     |
| `src/policy/`                   | `observe.ts` (new content, numbering, comparison), `lifecycle.ts` (approve, reject, in force), `serve.ts`, `settings.ts` |
| `src/consents/`                 | `record.ts` (checks, receipt and proof, storing), `state.ts` (consent state), `merge.ts` (identity merge)                |
| `src/reports/`                  | Intake of findings, drift and Content-Security-Policy reports, with deduplication                                        |
| `src/events/`                   | `intake.ts` (`POST /v1/events`), `plan.ts` (planning an append), `core-events.ts` (events core records itself)           |
| `src/user/`                     | The privacy portal's logic (`portal.ts`) and the shapes its API answers (`types.ts`)                                     |
| `src/admin/`                    | The admin API by topic, and the shapes it answers (`types.ts`)                                                           |
| `src/requests/`                 | Data-subject requests: filing, hand-over, status, deadline; `tasks.ts` (deletion tasks); when an erasure is complete     |
| `src/webhooks/`, `src/queue.ts` | Queue messages, signed calls to apps, webhook delivery, the consumer of the queue and of its dead letters, the retry     |
| `src/plugins/`                  | The registry of the build, the built-in plugins (`sdm`, `core.notify-webhook`), notification dispatch                    |
| `src/log/`, `src/archive/`      | The hash chain, signed checkpoints, the archive in R2                                                                    |
| `src/store/`                    | The only place that may use Drizzle or the D1 binding: schema, `Store` interface, D1 adapters, runtime migration         |
| `drizzle/`                      | Generated SQL migrations. Never edited by hand                                                                           |
| `test/`, `vitest.shared.ts`     | Worker tests in workerd, and the network they run in                                                                     |
| `e2e/`                          | Playwright tests of the dashboards, with a stub for everything outside core                                              |

## HTTP surface

Every endpoint of `ROUTES` (protocol §11) is implemented. Request bodies are strict.

| Method and path                                           | Caller                 | Module                 |
| --------------------------------------------------------- | ---------------------- | ---------------------- |
| `POST /v1/events`                                         | app server, middleware | `routes/events.ts`     |
| `GET /v1/sync/root`, `GET /v1/sync/buckets/:n`            | app server             | `routes/sync.ts`       |
| `GET /v1/subjects/:subject/events`                        | app server             | `routes/sync.ts`       |
| `POST /v1/apps/:app/policy/observed`                      | middleware             | `routes/policy.ts`     |
| `GET /v1/apps/:app/policy`                                | middleware, app server | `routes/policy.ts`     |
| `GET /v1/apps/:app/policy/versions`, `…/versions/:number` | middleware, app server | `routes/policy.ts`     |
| `POST /v1/apps/:app/policy/authored`                      | administrator          | `routes/policy.ts`     |
| `POST /v1/apps/:app/policy/versions/:number/approve`      | the privacy contact    | `routes/policy.ts`     |
| `POST /v1/apps/:app/policy/versions/:number/reject`       | the privacy contact    | `routes/policy.ts`     |
| `POST /v1/apps/:app/consents`                             | middleware             | `routes/consents.ts`   |
| `GET /v1/apps/:app/consents/:id/proof`                    | administrator          | `routes/consents.ts`   |
| `GET /v1/apps/:app/subjects/:subject/consent`             | middleware, app server | `routes/consents.ts`   |
| `POST /v1/apps/:app/merges`                               | middleware             | `routes/consents.ts`   |
| `POST /v1/apps/:app/findings`, `…/drift`, `…/csp-reports` | middleware             | `routes/reports.ts`    |
| `POST /v1/requests/:id/status`                            | app server             | `routes/reports.ts`    |
| `POST /v1/apps/:app/deletion-tasks`                       | app server             | `routes/deletion.ts`   |
| `GET /v1/apps/:app/deletion-tasks`                        | app server, admin      | `routes/deletion.ts`   |
| `POST /v1/apps/:app/deletion-tasks/:id/done`              | the privacy contact    | `routes/deletion.ts`   |
| `POST /v1/apps/:app/waiting`                              | middleware, app server | `routes/deletion.ts`   |
| `GET /.well-known/jwks.json`                              | anyone                 | `routes/well-known.ts` |
| `/admin/api/*`                                            | administrator          | `routes/admin.ts`      |
| `/user/api/*`                                             | a user with a session  | `routes/user.ts`       |
| `/admin/*`, `/user/*`                                     | browsers               | `routes/dashboards.ts` |

Status codes beyond the obvious: `201` when a policy version, a consent or a request was created
and `200` when it was already there; `202` for the three report endpoints.

### Authentication

Asymmetric throughout (protocol §10). There are no shared secrets.

- **App server.** `Authorization: Bearer <app token>`, verified against the key set at the app's
  `jwksUrl`.
- **Middleware.** `Authorization: Bearer <gate token>`, verified against the key set the
  middleware publishes on its site: `<gateOrigin>/.well-known/consentedge/gate-jwks.json`. The
  `gateOrigin` of an app is set in the admin API. An app without one has no middleware that
  could call (`jwks_unavailable`).
- `requireCaller(...kinds)` picks the keys by the token's `typ`, checks `iss` (the app slug),
  `aud` (core's origin) and the lifetime, and sets `c.var.caller` (`kind`, `app`, `claims`). A
  valid token of a kind the route is not for answers 403 `wrong_caller`. A route that names an
  app (`:app`) answers 403 `foreign_app` for another app's token. A person or organisation of
  another app is refused the same way (`assertOwnSubject`).
- Key sets are cached in the isolate and in KV. When a token names a key the cached set lacks,
  the set is loaded once more: the app, or the middleware, may have rotated its key.
- **Administrator.** A Cloudflare Access JWT (`Cf-Access-Jwt-Assertion`) or an OIDC ID token as
  bearer token, verified against the configured issuer (`requireAdmin`). The protocol routes
  for administrators use the same check as `/admin/api`, so with `ADMIN_HOSTNAME` set they too
  answer on that hostname only. `GET /v1/apps/:app/deletion-tasks` is read by the app and by an
  administrator: the `typ` of the bearer token says which check applies.
- **Privacy contact.** The administrator whose identity the deployment names as privacy contact
  (`PUT /admin/api/setup`), or the one an app names for itself. Only they approve and reject
  versions of that app (403 `not_privacy_contact`). A contact is an email address, or
  `sub:<subject>` where the identity provider sends no verified email.
- **User.** `POST /user/api/session` takes the identity token the app minted, once (`jti`), and
  answers a session token core signs. The rest of the user API takes the session token.

A 401 carries `WWW-Authenticate: Bearer` and a problem with a `code`: `missing_token`,
`unknown_app`, or one of the protocol's verification failures. A token is never echoed.

### Event intake

`POST /v1/events` takes the events that need no proof: `withdrawn` and the request events. The
app's server records origin `app`, the middleware origin `gate`. `screen()` in
`src/events/intake.ts` decides each event, in this order: `foreign_app`, `proof_required` (a
`consent`), `origin_not_allowed` (another origin than the caller's, or a `merged`),
`missing_authority`, `in_the_future`, `unknown_declaration`, `not_optional`,
`wrong_party_kind`, `deadline_too_late`.

- A `withdrawn` and a `request_erasure` with `declaration` are checked against the declarations
  of the version in force and, for an ID that version no longer has, the newest version that
  had it. A party can therefore still withdraw from a declaration the policy has dropped.
- Events stored for the middleware poke the app (`sync.poke`), so a withdrawal on the site takes
  effect in the app at once. Events stored for the app, and everything core records itself (the
  privacy portal, requests), poke the middleware of the app's site the same way, so they take
  effect on the site at once.
- Grants are not stored. The state of a party is computed from its events when it is read,
  because it depends on the version in force and on the time.

## Policy versions

`src/policy/observe.ts`, `lifecycle.ts`. Protocol §5 and §6.

- **Intake.** `POST …/policy/observed` (middleware, `source: "served"`) and
  `POST …/policy/authored` (any administrator, `source: "authored"`) run `observePolicy`:
  content that does not parse, or names another app, answers `invalid` with the issues; content
  whose root is the root of the app's latest version answers `known`; anything else becomes a
  new `pending` version with the next number.
- **Nothing is discarded.** A row of `policies` is never deleted and its content never changes.
- **Comparison.** The new content is compared with the version in force (`comparePolicies`),
  with the highest revision every declaration ever had in force as history. Tier, reasons, rule
  violations, notes and the declarations to ask again are stored with the version. A revision
  raised without another change of the declaration is no violation: the repository raises it
  when a data path changed, and core cannot see the data paths. It is a new revision, with a
  note for the privacy contact.
- **Superseding.** A new version supersedes earlier versions that are still `pending`. An
  `approved` version that waits for its date stays. When a version comes into force, the one in
  force and every earlier `pending` or `approved` version are superseded in the same
  transaction (`enforcePolicy`).
- **Notification.** The privacy contact is told of a new pending version through the queue:
  message `notify`, handled by the notifier plugins (see "Plugins"). No request waits for it.
- **Approval.** `approvePolicy` compares again with the version in force now and refuses a
  change that breaks a revision rule (`invalid_policy`, with `errors`). It needs a value for
  every variable the policy uses, in every branch (`invalid_request`, code `missing_variables`,
  with `missing`). Only those values are kept on the version. `effectiveAt` in the past or
  absent means now.
- **A change of values** (`policy/values.ts`). When `PUT /setup` or `PUT /apps/:app` gives a
  variable another value than the served version was approved with, core makes a new `pending`
  version of the same text for the privacy contact to approve. The app does not redeploy.
- **In force.** A version whose date has come is brought into force at once, otherwise by the
  scheduled run. The app gets the `policy.in_force` webhook, once per version (`announced_at` is
  set by compare and set, and taken back if enqueuing fails), and the notifiers are told.
- **Serving.** `GET /v1/apps/:app/policy` answers the version in force with its text and the
  approved values; the middleware renders it. Core renders itself for the privacy portal and for
  the admin preview (`servePolicy`): `renderPolicy` over `withConsentedgeSection(policy)`, with
  the rights hook built from the deployment's rights sections.

Rights sections are a deployment setting: a list of `{ jurisdiction, locale, markdown }`. The
first whose selectors cover the visitor's jurisdiction and whose locale fits the policy's is
rendered after the policy's own parts and before consentedge's own section. They are not part of
a version: a variable only they use is filled with the deployment's current value, and a section
that names a variable without a deployment value is not saved (`missing_variables`).

## Consents, proofs and state

`src/consents/`. Protocol §7.

`POST /v1/apps/:app/consents` takes `{ event, proof, receipt }`. In order:

1. **The record** (`checkConsentRecord`): its app is the caller's; its origin is `gate`; the
   actor's authority covers a consent; it is not dated in the future; the version it names was
   in force at some time and has the record's root; `recordRefusal` against that version's
   declarations; every offered declaration has the version's revision and block hash. Refusals
   are `invalid_event` (422) with a `code`, among them `unknown_declaration` and
   `offer_mismatch`.
2. **The receipt** (`verifyConsentReceipt`): signed by the app's middleware, issued by the
   app's `gateOrigin`, over exactly this record. `invalid_proof` (422), `code: "receipt"`, with
   the `reason`.
3. **The proof** (`verifyConsentProof`): it verifies on its own, its hash is the record's
   `proof`, and the choices fit the button. `invalid_proof`, `code: "proof"`, with `failures`.
4. **Storing.** The proof goes to `consent_proofs`, by app and event ID, then the event to the
   log. The proof is written first, so an event in the log always has its proof.

The answer is `{ id, status, state }`. The app is poked.

**State.** `GET …/subjects/:subject/consent` answers `computeConsentState` over the party's
events and the version in force, with the site's two periods (`expiryOf`: `apps.validity`,
default `P1Y`, and `apps.ask_again_lead`, default `P90D`). A grant older than the validity reads
`expired`. A grant within the lead of its expiry reads `granted` with `askAgain: true`: it
still counts, and the middleware asks again. The state also lists what the party was
`presented` with for the version in force, required declarations of a zone included. The skew window of grant state is the protocol's
default (0), so core, the middleware and the app compute the same state from the same records.
`SKEW_WINDOW_SECONDS` only bounds how far ahead a record may be dated.

**Erasure** (`requests/erasure.ts`, protocol §7). `afterStored` runs for every event that was
just stored, whoever recorded it. When it completes an erasure without `declaration`, core
deletes the proofs of the party and of every visitor its `merged` records link. The grants end
by the schema package's rule (`erasurePosition`): the state reads `none`. A request event of the
middleware becomes a request core follows and hands to the app. A consent core already has is
not stored again, so its proof does not come back. The events stay in the hash-chained log; see
"Limits".

**Identity merge.** `POST …/merges` takes `{ anonymous, account, occurredAt, answer? }`
(`mergeIdentities`). A pair merged before answers `merged` again with the stored records.
Without conflicts core records one `merged` event (`mergeRecord`). It carries the visitor's
grants and the visitor's answer (`answered`): the policy version it answered last with its root
hash, what was presented for it, and what the account takes over as declined. The account then
counts as having answered that version. With conflicts and no answer
it records nothing and lists them. With an answer, the answer must be a consent of the account
for the version in force that offers and presents exactly the conflicting declarations, not
dated before the merge, with a receipt and a proof that verify; core then records the merge and the answer.
`409` (`no_policy_in_force`) while no version is in force.

## Reports from the middleware

`src/reports/intake.ts`. Protocol §12. Each endpoint takes 1 to 500 entries and answers
`{ accepted }`.

- **Findings** are stored one row per thing seen: the key is the hash of the app and
  `findingKey` (kind, decision, name, host, declaration, source, directive, path). A finding
  seen again adds to `count` and widens `first_seen_at` and `last_seen_at`.
- **Drift reports** likewise, keyed by kind, method, path, declarations and policy version.
- **Content-Security-Policy reports** are stored as violations (keyed by all their members),
  and every violation with a host becomes a finding of source `csp`: `blocked` with the
  declaration and pattern when a script or host pattern of the version in force covers it,
  `unknown` otherwise. This is the live detection of undeclared hosts.

No report names a party; the schemas are strict and take no query string.

## Admin API

Under `/admin/api`. Every route requires an administrator, answers JSON and is sent with
`Cache-Control: no-store`. State-changing requests from another site are refused
(`cross_site_request`). Shapes are in `src/admin/types.ts` and `src/store/types.ts`.

| Method and path                                   | What it does                                                                                                                                       |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /session`                                    | `{ identity }`                                                                                                                                     |
| `GET /setup`                                      | `SetupStatus`: checks, settings, whether the caller is the privacy contact                                                                         |
| `PUT /setup`                                      | `{ privacyContact, variables?, rightsSections? }`. See "Setup"                                                                                     |
| `GET /apps`                                       | `{ apps: AppRecord[] }`                                                                                                                            |
| `GET /apps/:app`                                  | `{ app, privacyContact, policy: { inForce, pending, latest } }`: the effective contact and the version numbers                                     |
| `PUT /apps/:app`                                  | Creates or replaces a site. Body below                                                                                                             |
| `DELETE /apps/:app`                               | Removes the registration; `409 app_has_records` if the app has events, requests or policy versions                                                 |
| `GET /region-rules`                               | `{ source, rules }`: the regional rules to choose from, each with `review` (status, dates, sources), and the package they were generated from      |
| `GET /policy/pending`                             | `{ versions: PolicyVersionSummary[] }`: what waits for a decision, across apps, oldest first, with tier and reasons                                |
| `GET /apps/:app/policy/versions`                  | `{ versions: PolicyVersionSummary[] }`, newest first                                                                                               |
| `GET /apps/:app/policy/versions/:number`          | `PolicyVersionDetail`: text, `previous` (number and text to diff against), stored and current comparison, `variables`, `mayDecide`                 |
| `GET /apps/:app/policy/versions/:number/preview`  | `?country=&region=`. `{ ok, jurisdiction, markdown, view }` as served there, or `{ ok: false, missing }`                                           |
| `POST /apps/:app/policy/authored`                 | `{ content }`: the policy of a site without the SDK. Same as the protocol route                                                                    |
| `POST /apps/:app/policy/versions/:number/approve` | `{ variables, effectiveAt? }`. The privacy contact only                                                                                            |
| `POST /apps/:app/policy/versions/:number/reject`  | `{}`. The privacy contact only                                                                                                                     |
| `GET /findings`                                   | `?app=&kind=&decision=&limit=`. `{ findings: FindingRecord[] }`, last seen first                                                                   |
| `DELETE /findings/:key`                           | Removes a finding that was dealt with. It comes back when it is seen again                                                                         |
| `GET /drift`, `DELETE /drift/:key`                | `?app=&kind=&limit=`. `{ reports: DriftRecord[] }`                                                                                                 |
| `GET /csp-violations`                             | `?app=&limit=`. `{ violations: CspViolationRecord[] }`                                                                                             |
| `GET /events`                                     | Record search: `?app=&subject=&declaration=&type=&from=&to=&cursor=&limit=`. `{ entries, next }` in log order                                      |
| `GET /export`                                     | `?subject=&app=`. A party's records as a download: consent state, events, the IDs of the consents with a stored proof, requests                    |
| `GET /apps/:app/consents/:id`                     | `ProofInspection`: the stored proof verified again, the receipt check, the decoded trace, button text and boundaries, landing point, proof of read |
| `GET /requests`, `GET /requests/:id`              | `?app=&subject=&status=&open=1&overdue=1&limit=`                                                                                                   |
| `POST /requests/:id/retry`, `…/complete`          | Hands a request over again; completes one by hand. An erasure with open deletion tasks stays in progress                                           |
| `GET /deletion-tasks`                             | `?app=&status=&subject=&request=&cursor=`. `AdminDeletionTasks`: the tasks oldest first, each with `doneBy` and `mayDecide`, `next`, and `counts`  |
| `POST /apps/:app/deletion-tasks/:id/done`         | `{}`. Marks a task done. The privacy contact only. Same as the protocol route                                                                      |
| `GET /waiting`                                    | `WaitingStatus`: how many messages core holds for retry and since when, and the latest report of each middleware and app                           |
| `GET /log/verify`                                 | `?after=&limit=&archive=deep`. `LogStatus`: the chain, the head, the archive, the checkpoint                                                       |
| `GET /ropa`                                       | `?app=`. The record of processing: one activity per declaration of the versions in force                                                           |
| `GET /plugins`, `PUT /plugins/:id/config`         | The plugins of the build with the JSON Schema of their configuration; sets a configuration                                                         |
| `GET /evidence`, `GET /evidence/:id`              | Evidence exports                                                                                                                                   |

**A site** (`PUT /apps/:app`, `AppSchema` in `src/admin/apps.ts`):

| Member           | Meaning                                                                                                    | Default       |
| ---------------- | ---------------------------------------------------------------------------------------------------------- | ------------- |
| `jwksUrl`        | Where the app publishes its keys. Required                                                                 |               |
| `baseUrl`        | Base URL of the endpoints the app implements                                                               | none          |
| `gateOrigin`     | The origin of the site the middleware stands on: an `https:` origin without a path                         | none          |
| `validity`       | How long a consent lasts: an ISO 8601 duration of at least a day (`MIN_VALIDITY_SECONDS`). The hard expiry | `P1Y`         |
| `askAgainLead`   | How long before the expiry the party is asked again: an ISO 8601 duration shorter than `validity`          | `P90D`        |
| `cspMode`        | `report-only` or `enforce`. The middleware reads it from `GET /v1/apps/{app}/settings`                     | `report-only` |
| `regionRules`    | IDs of the regional rules chosen for the site; `null` for all that consentedge ships                       | `null`        |
| `variables`      | Template variable values of this app; they override the deployment's when an approval is prefilled         | `{}`          |
| `privacyContact` | The contact who decides on this app's versions                                                             | deployment's  |

`validity`, `askAgainLead`, `cspMode` and `regionRules` are served to the site's middleware,
with the deployment's rights sections, on `GET /v1/apps/{app}/settings` (protocol §11, "Site
settings"). A lead that is not shorter than the validity is refused (400, `invalid_periods`). A
site that names no lead gets `P90D`, or `PT0S` (asked again only after the expiry) when its
validity is not longer than that.
The middleware has no variables for them, so the form is the one place they are set.

A `PUT` replaces the whole record: members left out go back to their defaults. Once a privacy
contact is named, only they change an app's `privacyContact` and `variables`.

**Findings** carry what a later lookup in a catalogue of declaration templates needs: `kind`
(`cookie`, `storage`, `script`, `host`), `decision`, `name`, `pattern` and `declaration` (for
`blocked`), `host`, `where: { path, source, directive? }`, `count`, `firstSeenAt`, `lastSeenAt`,
and the `key` to remove it by.

### Setup

`PUT /admin/api/setup` names the privacy contact, the deployment's template variable values and
the rights sections. Naming the first contact is open to any administrator. After that only the
contact names another one, and only the contact changes variables and rights sections: they
decide what approved versions say. An email contact is the same in any case; a `sub:` contact is
compared exactly, so one that differs only in case is another identity. The setup status has one required check (`privacy_contact`)
and two advisory ones (`core_origin`, `apps`).

## User API

Under `/user/api`: what the privacy portal talks to. Shapes are in `src/user/types.ts`.

| Method and path                                        | What it does                                                                                                                                             |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /session`                                        | Takes the app's identity token as bearer token, once. `201` with `{ token, expiresAt, app, actor, subject, authority }`                                  |
| `GET /session`                                         | The session's claims                                                                                                                                     |
| `GET /choices`                                         | `ChoicesView`: the party's consent state, and the declarations that apply here grouped by category, each with the Markdown of its block and its `choice` |
| `POST /consents`                                       | `{ declarations, proof }`: an explicit grant. `201` with `{ id, status, state }`                                                                         |
| `POST /withdrawals`                                    | `{ declarations }`: an active withdrawal. `201` with `{ id, state, guidance }`                                                                           |
| `GET /versions`                                        | `VersionsView`: the versions that are or were in force, and the one the party answered last                                                              |
| `GET /versions/:number`                                | `VersionView`: one of them as served to this visitor, Markdown and structured view                                                                       |
| `GET /requests`, `POST /requests`, `GET /requests/:id` | Export and erasure requests. `{ kind, declaration? }`; a `declaration` only for an erasure. Each answers `tasks` and `guidance`                          |
| `GET /records`                                         | The party's own events                                                                                                                                   |

- **Where the visitor is.** The jurisdiction comes from Cloudflare's location data
  (`request.cf.country`, `regionCode`) through the site's regional rules; the signal is the
  header `Sec-GPC`. An unknown location gets the fallback rule. Nothing of it is kept except
  the region code and the signal in the record's `context`.
- **A consent needs a proof like any other.** The portal's page records the interaction and
  sends a `ConsentProof` with `surface: "portal"` and the button `confirm`. Core builds the
  record (origin `core`, the version in force, `offered` and `granted` exactly the declarations
  switched on), signs the receipt with its own key (issuer: core's origin) and runs the same
  checks as for the middleware. Offered is only what was switched on, so nothing else reads
  `declined`.
- **Global Privacy Control.** A declaration the signal refuses is marked `gpcRefused` and can
  still be granted here; the record keeps `context.gpc: true`, and the grant then stands
  against the signal.
- **A withdrawal takes effect at once**: the state core answers changes with the record, and
  the app is poked. A declaration the policy has dropped can still be withdrawn.
- **What is presented.** A consent of the portal presents exactly what it offers
  (`presented`). The choices view lists each declaration's `zones`; the portal asks for the
  site as a whole, so a declaration with zones can be granted here.
- **Deletion guidance** (protocol §12). After a withdrawal, and with every erasure request,
  the answer carries `guidance`: the deletion rules of the method `user` of the declarations
  concerned, from the version in force (`deletionGuidance`). A request also carries `tasks`
  (`{ total, open }`): the manual deletion steps it waits for.
- **Who may.** Granting and withdrawing need `consent.manage`, and a person acts for themselves
  only. A representative acts for an organisation, on the organisation's declarations. Other
  members read the organisation's choices (`mayConsent: false`). Requests need `data.request`.
- **Bound.** One party causes at most 60 records per hour here (429 with `Retry-After`).

## Dashboards

Core serves two single-page apps as static files through the `ASSETS` binding
(`wrangler.jsonc`, `assets`; `run_worker_first`, so `src/routes/dashboards.ts` answers every
request): the admin dashboard under `/admin/` and the privacy portal under `/user/`. Each is a
build of its own with its own files (`dist/client/admin`, `dist/client/user`); every path below
a dashboard that is not a built file answers its entry page. `dashboard/README.md` describes the
front end.

- **Nothing from elsewhere.** Both pages are sent with a content security policy that allows
  scripts, styles, fonts, images and connections from core's own origin only, and with
  `Referrer-Policy: no-referrer`. There are no web fonts, CDNs or analytics.
- **Admin.** The page holds nothing. Behind Cloudflare Access every request carries the Access
  JWT by itself. With an OpenID Connect sign-in the ID token is handed over once in the fragment
  (`/admin/#id_token=…`) and kept in memory; the redirect to the identity provider is not built.
  With `ADMIN_HOSTNAME` set, the admin dashboard, like the admin API, exists on that hostname
  only.
- **Privacy portal.** The app links to `/user/#token=<identity token>`.
  The page removes the fragment, exchanges the token at `POST /user/api/session` and keeps the
  session token in memory. No cookie, no storage: reloading ends the session.
- **Build.** `pnpm build` must run before `wrangler dev`, the tests and a deploy; the `dev`,
  `test`, `test:e2e` and `deploy` scripts do it.

## Data-subject requests

1. `POST /user/api/requests` records `request_export` or `request_erasure` with a deadline one
   calendar month ahead (`oneMonthAfter`), stores the request as `pending`, and
   enqueues two messages: the hand-over, and the `request.created` webhook.
2. The queue consumer sends a signed `POST /export` or `POST /erase` to the app with
   `{ request, subject, declaration?, deadline }`. The app's answer `{ id }` makes the request
   `in_progress`. A refusal is retried by the queue.
3. Completion reaches core in either of two ways, both ending in `applyStatus`:
   - **Polling.** The scheduled run, and `GET /user/api/requests/:id`, send a signed
     `GET /requests/{id}` to the app.
   - **Report.** The app calls `POST /v1/requests/:id/status` (`:id` is core's request ID) with
     its app token and the document it would answer a poll with:
     `{ id, kind, status, completedAt?, download?, tasks? }` (`ROUTES.requestStatus`,
     `RequestStatusReportSchema`). The answer says how many deletion tasks are open
     (`openTasks`). Core keeps the report's `id` as the ID under which the app
     tracks the request if the hand-over has not stored one, so that it can still ask the app
     for the download link. The SDK reports every finished request this way.
4. `completed` records `request_completed` (origin `core`, no actor) and is final. For an
   erasure, `completed` says only that the app's part is done: see "Deletion tasks". For an
   erasure without `declaration` core then deletes the party's proofs of consent. `failed` shows
   in the admin API, where the request can be handed over again. `completedAt` from the app is
   used only if it lies between the request's creation and now.

A request is `overdue` while it is not completed and its deadline has passed. An app without a
base URL leaves its requests `pending`; the deployer fulfils them and calls
`POST /admin/api/requests/:id/complete`.

## Deletion tasks

`src/requests/tasks.ts`, `src/routes/deletion.ts`. Protocol §7, "Holdings and deletion".

1. The app sends the manual steps a withdrawal or an erasure leaves:
   `POST /v1/apps/:app/deletion-tasks` with `{ tasks }`. Core computes each ID
   (`deletionTaskId`), stores the task as `open` in `deletion_tasks`, and answers `stored`,
   `duplicate` or `rejected` per task (`foreign_app`, `unknown_request`). New tasks are
   announced to the notifiers (`deletion_tasks.created`, with their number and no party).
2. The privacy contact reads them in the admin dashboard (`GET /admin/api/deletion-tasks`)
   and marks each done (`POST …/deletion-tasks/:id/done`). Only the contact of the task's app
   may; core keeps who did it and when.
3. The first time a task is marked done core enqueues the webhook `deletion_task.done`, and
   the app drops the holding. The app can also read `GET …/deletion-tasks?status=done`.
4. **An erasure is complete only when its tasks are done.** Core keeps what the app last
   reported (`requests.reported_status`) and how many tasks it said it made
   (`requests.expected_tasks`). `settleErasure` asks `erasureProgress` whenever one of the
   three may have changed (a report, tasks that arrived, a task marked done) and records
   `request_completed` only then. Until then the request is `in_progress`, and the app is not
   polled again. An erasure without tasks completes with the app's report, as before.

A task names a party, a declaration, a target and a reference to find the data. It never holds
the data. The `instructions` are the text of the policy's deletion rule.

## Webhooks and the queue

Nothing in a request handler calls an app. Handlers enqueue; `handleQueue` (`src/queue.ts`)
delivers. Four kinds of message: a webhook (`sync.poke`, `policy.in_force`, `request.created`,
`deletion_task.done`),
a poke for the middleware (`gate.poke`: the `sync.poke` body as a signed `POST` to
`<gateOrigin>/.well-known/consentedge/poke`), the hand-over of a request, and a notification for
the notifier plugins (`notify`). A webhook is a `POST` to `<baseUrl>/webhooks` with the envelope
`{ v, id, sentAt, type, … }`; `id` is the same on every attempt. Every call to an app carries
`Consentedge-Signature` (`signRequest`: method, URL and body hash, issuer core's origin, audience
the app); the app verifies it against `/.well-known/jwks.json`.

Each message is settled on its own. Delivered, or nobody to deliver to (app removed, no base URL,
unreadable message): acknowledged. Otherwise retried after 30 seconds, doubling up to an hour;
after `max_retries` (8) the platform moves it to the dead-letter queue `consentedge-webhooks-dlq`.

**Nothing is lost in the dead-letter queue** (protocol §11, "Waiting records"). Core consumes it
too (`wrangler.jsonc` has a second consumer; `isDeadLetterQueue` tells the queues apart by the
`-dlq` suffix the deploy step gives). `holdDeadLetters` writes each message to
`waiting_messages`, by the ID of the queue message, and acknowledges it once it is written.
`retryWaiting`, in the scheduled run, offers up to 50 due messages again through the same
delivery code. A message that is delivered, or has nobody to go to, is forgotten; another one
waits longer before its next try (30 seconds, doubling up to an hour). `GET /admin/api/waiting`
counts them and names since when the oldest waits.

**Waiting reports.** `POST /v1/apps/:app/waiting` takes `{ waiting, since, reportedAt }` from a
middleware or an app: how many records it holds for retry. Core keeps the latest report per app
and source (`waiting_reports`); a report counted before the one it holds changes nothing. The
admin dashboard shows them beside core's own count.

The signature's issuer is core's origin. A request knows it; the scheduled run does not. Set
`CORE_ORIGIN`, or the webhooks of versions that come into force on a schedule wait in the queue
and status polls are skipped. A notification is not signed and needs no origin. The setup status shows this as the check `core_origin`.

## Scheduled jobs

`runScheduled` (`src/scheduled.ts`), every five minutes, each job on its own: bring approved
policy versions whose date has come into force, and announce versions whose announcement failed
earlier; poll the apps about requests in progress (50 per run) and hand over again the requests
that never reached their app; archive; sign a checkpoint of the log head; forget expired token
IDs and write budgets; remove old reports; offer the waiting messages again
(`ScheduledReport.waiting`).

## Log checkpoints

The hash chain shows a changed entry, but not entries missing at the end, and whoever can write
the table can compute a new chain. The scheduled run therefore signs the head of the log
(`{ seq, hash, at }`, with core's key, `typ: ce-log-checkpoint+jwt`) and keeps it in the archive
bucket as `log/checkpoint.jwt`, outside the database. `GET /admin/api/log/verify` answers
`checkpoint`: `ok`, `none`, `truncated` (the log ends before the checkpoint), `rewritten` (the
entry at that position has another hash) or `invalid` (not signed by this deployment). A log
that no longer matches gets no new checkpoint. Verification also compares the columns the store
indexes events by (`subject`, `type`, `request`, `occurred_at`) with the stored event
(`column_mismatch`). Entries removed after the last checkpoint cannot be seen, and somebody who
holds both the database and the bucket and the signing key can forge all of it.

## Archive

With `ARCHIVE_AFTER_DAYS` set, the scheduled run writes log entries older than that to R2 in
segments of 1,000 (`log/v0/<from>-<to>.ndjson`, one entry per line), each verified as a chain
before it is written, and records each segment in `archive_segments` with the entry hash before
it and at its end. `GET /admin/api/log/verify` checks those anchors against the live log; with
`archive=deep` it also reads every object, compares its hash and verifies its chain. A log that
was rewritten or cut within the archived stretch no longer matches.

**The archived rows are not deleted from D1.** Sync, the idempotency of `POST /v1/events`, the
consent state and the recomputation of digests on every append read a subject's complete events
from the database. Deleting soundly needs those three to read archived events too; that is not built.
Today the archive is a verified copy and an anchor, not a way to stay under D1's size limit.

## Plugins

Interfaces are in `@consentedge/plugin-api`. The plugins of a build are the built-in ones plus
`src/plugins/plugins.generated.ts`, which `scripts/generate-plugins.mjs` writes from the build
variable `CONSENTEDGE_PLUGINS` (module specifiers, comma-separated; each module default-exports a
plugin or an array). The committed file registers nothing.

Core uses three things of a plugin: its configuration (`/admin/api/plugins`), evidence exports
(`/admin/api/evidence`), and **notifiers**. A `notify` message on the queue is handed to every
notifier plugin with its stored configuration (`notifyAll` in `src/plugins/notify.ts`); if one
throws, the message is retried for all, so a notifier must cope with a repeat. Core sends
`policy.pending` when a new version awaits approval and `policy.in_force` when one came into
force. A notification carries identifiers only: app, version number, root hash, tier.

Built in:

- `sdm`: lists the seven protection goals of the Standard-Datenschutzmodell with the mechanisms
  that serve each and a few facts about the deployment.
- `core.notify-webhook`: posts each notification as JSON to the URL in its configuration
  (`{ url }`), for example the incoming hook of a mail or chat service. Without a URL it does
  nothing, so a fresh deployment notifies nobody until one is set.

The other kinds (storage adapter, detection source, consent sync, dashboard panel) are
interfaces only: nothing in core calls them yet.

## Deployment

`wrangler.jsonc` is generic. `pnpm --filter @consentedge/core run deploy` runs
`scripts/deploy.mjs`, which applies `CONSENTEDGE_*` build variables, generates the plugin module
and runs `wrangler deploy` with the result (`wrangler.deploy.json`, not committed). `--dry-run`
bundles without uploading; `--print` shows the configuration.

| Build variable                 | Meaning                                                                                                                                                                                 |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CONSENTEDGE_D1_DATABASE_ID`   | **Required.** The deploy step refuses to run without it: a database created automatically has no jurisdiction. Create it first, e.g. `wrangler d1 create consentedge --jurisdiction=eu` |
| `CONSENTEDGE_D1_DATABASE_NAME` | Default `consentedge`                                                                                                                                                                   |
| `CONSENTEDGE_KV_NAMESPACE_ID`  | Default: none, Wrangler provisions the namespace                                                                                                                                        |
| `CONSENTEDGE_R2_BUCKET`        | Default `consentedge-archive`                                                                                                                                                           |
| `CONSENTEDGE_QUEUE`            | Default `consentedge-webhooks`; the dead-letter queue adds `-dlq`                                                                                                                       |
| `CONSENTEDGE_WORKER_NAME`      | Default `consentedge-core`                                                                                                                                                              |
| `CONSENTEDGE_ROUTES`           | Custom domains, comma-separated                                                                                                                                                         |
| `CONSENTEDGE_PLUGINS`          | Plugin modules to build in                                                                                                                                                              |
| `CONSENTEDGE_VAR_<NAME>`       | Sets the Worker variable `<NAME>`                                                                                                                                                       |

The deployed configuration has `keep_vars` and writes only the variables given as
`CONSENTEDGE_VAR_<NAME>`, so variables and secrets set on the Worker survive a deploy. Core has a
default for every variable. Still to do by hand once: the secret `SIGNING_KEY`, the queues, and
the admin sign-in variables.

## Storage

`src/store/schema.ts` defines the tables; `src/store/store.ts` the `Store` interface, split into
`AppStore`, `PolicyStore`, `ProofStore`, `ReportStore`, `EventStore`, `SettingsStore`,
`RequestStore`, `DeletionTaskStore`, `WaitingStore`, `TokenStore` and `ArchiveStore`. The rest of core, tests included, seeds and
reads through it.

| Table              | Content                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `apps`             | Slug, JWKS URL, endpoint base URL, middleware origin, validity, ask-again lead, CSP mode, regional rules, variables, privacy contact |
| `policies`         | Every policy content per app: number, root, source, the `PRIVACY.md`, snapshots, approved values, state, tier, comparison, the times |
| `events`           | The log: position, event ID, app, the event as canonical JSON, previous and own entry hash                                           |
| `consent_proofs`   | The proof of consent and the receipt of a consent record, by app and event ID, with the subject                                      |
| `findings`         | One row per finding: kind, decision, name, pattern, declaration, host, where it was seen, count, first and last time                 |
| `drift_reports`    | One row per run-time drift: kind, method, path, declarations, policy version, count, first and last time                             |
| `csp_violations`   | One row per Content-Security-Policy violation: directive, host, path, keyword, page, enforced, count, first and last time            |
| `digests`          | Subject digest per app and bucket                                                                                                    |
| `digest_buckets`   | Bucket digest per app                                                                                                                |
| `requests`         | Data-subject requests with deadline, status, declaration, the app's ID, the two event IDs, the app's last report and its task count  |
| `deletion_tasks`   | Deletion tasks by their hash: app, subject, declaration, request, the task as sent, `open` or `done`, when and by whom it was done   |
| `waiting_messages` | Queue messages taken from the dead-letter queue: the message, since when it waits, attempts, when it is tried next                   |
| `waiting_reports`  | The latest waiting report per app and source (`gate` or `app`): count, since when, when it was counted                               |
| `settings`         | Deployment settings as key and JSON value: `privacy_contact`, `variables`, `rights_sections`, `plugin_config`                        |
| `seen_tokens`      | IDs of identity tokens already used, until they expire                                                                               |
| `write_budgets`    | Events recorded per subject and hour through the user API                                                                            |
| `archive_segments` | Stretches of the log written to R2, with their anchor hashes                                                                         |

Things to know:

- **Lifecycle changes are compare-and-set.** `approvePolicy`, `rejectPolicy`, `enforcePolicy`,
  `supersedePolicy` and `updateRequest(id, patch, expect)` change a row only if it is still in
  the expected state. `createPolicy` inserts under the number the caller computed and answers
  false when another request took the number; the caller reads the latest version again.
- **Coming into force is one transaction**: the version becomes `in_force`, and the one that
  was, with earlier waiting versions, becomes `superseded` (`db.batch`). There is no lock.
- **Bulk statements use `json_each`.** D1 allows 100 bound parameters per statement, so lists and
  rows travel as one JSON parameter (`jsonList`, `jsonRows`, `statement` in `src/store/d1/db.ts`).
  A batch of 500 events costs the same few statements as a batch of one; so does a report.
- **Drizzle cannot batch raw SQL that has parameters** (0.45: `SQLiteRaw` has no prepared
  statement to bind). Those batches go to the D1 client directly, `db.$client.batch`.
- **Appends are optimistic.** `appendEvents` reads a snapshot in one batch, plans all rows
  (`planAppend`), and writes them in a second batch, which D1 runs as a transaction. Log positions
  are explicit and consecutive, so if another writer appended in between, the insert collides on
  the position, the transaction rolls back and the append is planned again after a short random
  wait (up to 24 times, then `StoreBusyError`, answered as 429 with `Retry-After`). The same
  collision catches an event ID stored concurrently.
- **No grants table.** Consent state is computed from a party's events on reading.
- **Record search by declaration** reads the event bodies with SQLite's JSON functions
  (`offered`, `declarations`, `carried`, `declaration`). It is not indexed.
- **The log is one chain for the deployment**, across apps. `store.verifyLog({ after, limit })`
  checks a stretch: positions without gaps, each entry naming the previous entry's hash, each
  stored event hashing to its ID, each entry hash right, the indexed columns agreeing with the
  event.
- **Digests are kept current on write**, so the sync reads never look at events: the root is 256
  rows, a bucket one index range. The price is paid on intake, which reads the subject digests of
  every bucket it touches to recompute those buckets.

### Changing the schema

1. Edit `src/store/schema.ts`.
2. `pnpm --filter @consentedge/core db:generate`. This runs `drizzle-kit generate` and bundles the
   SQL into `src/store/migrations.generated.json`. Commit both.
3. `pnpm test` fails if the bundle does not match `drizzle/`.

### Runtime migration

There is no deploy step for the database. The first request that goes through `withStore()` in an
isolate asks the database for its newest applied migration (one single-row query). If the build
carries newer ones, the isolate calls the `MigrationLock` Durable Object, which applies them, one
transaction per migration, and joins concurrent callers into the same run. A failed attempt is
forgotten, so the next request tries again. A database that is ahead of the build is left alone.
The first response of an isolate reports the wait in `Server-Timing: schema;dur=…`.

Applied migrations are recorded in `__drizzle_migrations` with the same values Drizzle's own
migrator writes. Drizzle's migrator itself cannot run in a Worker: it reads the migration folder
from the file system.

Because migrations are applied while requests are being served, a migration must be compatible
with the code of the previous deployment for the moment both run: add first, remove in a later
release. `0003_app_owned_policy` adds the tables and columns of the app-owned policy model;
`0004_remove_old_model` drops what the model before it used (manifests, sections, the old policy
versions, grants, purpose settings, CI trust). They were written together because nothing was
deployed between them. Generating a migration that both adds and removes makes `drizzle-kit`
ask whether a table or column was renamed; generate the additions first, then the removals.

## Configuration

`wrangler.jsonc` is generic. IDs in it are placeholders for local development and tests.

| Name                                                       | Kind           | Meaning                                                                                                                                                                                            |
| ---------------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SIGNING_KEY`                                              | secret         | Core's Ed25519 private JWK                                                                                                                                                                         |
| `CORE_ORIGIN`                                              | variable       | Core's public origin: `aud` of app tokens, issuer of what core signs. Empty: the origin of the request, and no origin at all for scheduled work                                                    |
| `SKEW_WINDOW_SECONDS`                                      | variable       | How far ahead of core's clock a record may be dated. Default 300                                                                                                                                   |
| `JWKS_CACHE_TTL_SECONDS`                                   | variable       | Lifetime of cached key sets (apps, middlewares, admin), at least 60. Default 300                                                                                                                   |
| `RETIRED_PUBLIC_KEYS`                                      | variable       | JWKS document of retired public keys to keep publishing                                                                                                                                            |
| `USER_SESSION_TTL_SECONDS`                                 | variable       | Lifetime of user sessions, 60 to 3600. Default 900                                                                                                                                                 |
| `ADMIN_JWT_ISSUER`, `ADMIN_JWT_AUDIENCE`, `ADMIN_JWKS_URL` | variables      | The admin sign-in. All three, or the admin API is closed. For Access: `https://<team>.cloudflareaccess.com`, the application's AUD tag, `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs` |
| `ADMIN_HOSTNAME`                                           | variable       | If set, the admin API answers on this hostname only                                                                                                                                                |
| `ARCHIVE_AFTER_DAYS`                                       | variable       | Age from which log entries are copied to R2. Empty or 0: off                                                                                                                                       |
| `MIN_VALIDITY_SECONDS`                                     | variable       | The shortest validity an administrator may set for a site, in seconds. Default 86400, a day. The end-to-end tests of the example app lower it                                                      |
| `DB`                                                       | D1             | The store                                                                                                                                                                                          |
| `MIGRATION_LOCK`                                           | Durable Object | Serialises schema migration                                                                                                                                                                        |
| `CACHE`                                                    | KV             | Caches only (key sets, plugin caches)                                                                                                                                                              |
| `WEBHOOK_QUEUE`, `WEBHOOK_DLQ`                             | Queues         | Webhook delivery, request hand-over and notifications, and the dead-letter queue                                                                                                                   |
| `ARCHIVE`                                                  | R2             | Log segments and the signed log checkpoint                                                                                                                                                         |
| `ASSETS`                                                   | Static assets  | The two dashboards, built into `dist/client`                                                                                                                                                       |

The cron trigger `*/5 * * * *` runs the scheduled jobs.

Set `CORE_ORIGIN` when core is reachable under more than one hostname; otherwise a token is
accepted for whichever hostname the request arrived on.

## Tests

Tests run in workerd through `@cloudflare/vitest-plugin` against real local D1, KV, queues, R2 and
the Durable Object. Nothing stands in for a binding. `vitest.shared.ts` generates every key for
each run (core's signing key, the test apps' keys, the keys of the middleware in front of each
app, an RSA key for the admin sign-in) and answers the network:

- `https://<app>.test` is a test app and its site: the app's key set, the endpoints an app
  implements (`/webhooks`, `/export`, `/erase`, `/requests/:id`), and the middleware's key set at
  `/.well-known/consentedge/gate-jwks.json`. It verifies core's signature on every call as an
  app would and remembers what it received; `received()`, `controlApp()` and `waitForReceived()`
  in the harness read and steer it. `POST /__notify` takes what the built-in notifier posts.
  Webhooks and notifications reach it through the real local queue and its consumer.
- `https://access.test` publishes the key set of the admin sign-in.

`test/support/harness.ts` calls the Worker and signs tokens as an app (`as`), as its middleware
(`gate`), as an administrator and as a user. `test/support/fixtures.ts` builds what the tests
send: a `PRIVACY.md` (`privacyMd`), a proof that verifies (`proofOf`), a consent with its proof
and the middleware's receipt (`consentOf`), and the short path to a policy in force (`inForce`).

| File                                | What it covers                                                                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `flow.test.ts`                      | Policy observed, pending, approved, in force, consent with proof, state; withdrawal; expiry and asking again; zones; versions    |
| `policy.test.ts`                    | Numbering, known and invalid content, who decides, variables, schedule, revision rules, authoring, isolation                     |
| `consents.test.ts`                  | Proof and receipt failures, the record against its version, organisations, authentication failures, isolation, erasure of proofs |
| `merge.test.ts`                     | Merge with and without conflicts, the answered version and what stays declined, the answer flow, refusals                        |
| `reports.test.ts`                   | Findings, drift and CSP reports: deduplication, decisions, strictness, isolation                                                 |
| `events.test.ts`, `sync.test.ts`    | Event intake and its reasons; digests and the sync procedure                                                                     |
| `user.test.ts`, `admin.test.ts`     | The two JSON APIs                                                                                                                |
| `requests.test.ts`, `queue.test.ts` | Data-subject requests; webhooks, notifications and retries                                                                       |
| `deletion.test.ts`                  | Deletion tasks: intake, listing and paging, who marks done, the webhook, erasure that waits for them, guidance in the portal     |
| `waiting.test.ts`                   | The dead-letter consumer, retry from the scheduled run with real time between tries, waiting reports, the admin view             |
| `store.test.ts`, `migrate.test.ts`  | The store layer and runtime migration                                                                                            |
| `chain.test.ts`, `archive.test.ts`  | The hash chain, checkpoints, the archive                                                                                         |
| `auth.test.ts`, `privacy.test.ts`   | App tokens and core's keys; nothing about a client is stored                                                                     |
| `dashboards.test.ts`                | Serving the built dashboards. Needs `pnpm build`                                                                                 |

The app servers are shared by all test files of a run, so a file that looks at what an app
received uses an app of its own. `createApp({ fetch, send, now })`,
`handleQueue(batch, env, ctx, deps)` and `runScheduled(env, now, deps)` take injected
dependencies for the tests that decide what an app answers or what time it is.

Tests of one file share storage, and nothing is rolled back between them. Do not rely on what
another test left behind: call `clearRecords()` or `wipeDatabase()` from `test/support/harness.ts`
in `beforeEach` or `beforeAll`. Messages of an earlier test may still be in the queue: match what
arrives by its content. The test harness for queues does not report the delay a retry asked for;
`retryDelaySeconds` is tested on its own.

## Measurements

The numbers below were measured before the app-owned policy model, when an append also wrote a
grants table; they have not been measured again.

`pnpm --filter @consentedge/core bench`, local D1 (workerd on a development machine), one app,
100,000 subjects with one event each. The clock inside workerd has millisecond resolution.

| What                                                            | Result                                                               |
| --------------------------------------------------------------- | -------------------------------------------------------------------- |
| Loading 100,000 subjects in batches of 500                      | 34.6 s, 0.35 ms per event                                            |
| A batch of 500 new subjects: at 500 / 50,000 / 100,000 subjects | 42 ms / 147 ms / 333 ms                                              |
| Intake of one event (new or existing subject, or duplicate)     | median 4 ms                                                          |
| `POST /v1/events` with one event, with token verification       | median 6 ms                                                          |
| Root (256 rows)                                                 | median 1 ms                                                          |
| One bucket (about 390 subjects)                                 | median 2 ms                                                          |
| A subject's events                                              | median 1 ms                                                          |
| Verifying 5,000 log entries                                     | 81 ms                                                                |
| Database size                                                   | 125 MB, about 1.25 kB per event                                      |
| First request, database never migrated                          | 227 ms the first time (the Durable Object starts), median 5 ms after |
| First request of an isolate, database current                   | under 1 ms                                                           |

Reading the numbers: the sync reads do not grow with the number of events, and a bucket read grows
with subjects per bucket (subjects / 256). Intake of a batch grows with the number of subjects in
the buckets it touches: a batch of 500 distinct subjects touches most of the 256 buckets and so
reads most subject digests. If a deployment grows well past this size, recompute bucket digests
lazily (mark a bucket stale on intake, recompute on the next sync read) instead of on every
append; the `digest_buckets` table already has the shape for it. At about 1.25 kB per event, D1's
10 GB limit is reached near 8 million events, so the archive to R2 matters earlier than the
number of subjects suggests.

## End-to-end tests

`pnpm test:e2e` builds the dashboards and runs Playwright (`e2e/tests`, in file order, one
worker) against `node e2e/server.ts`: the real Worker under `wrangler dev` with local bindings in
a fresh directory, and a stub (`e2e/support/stub.ts`) for what lies outside core: the admin
sign-in, the apps with their endpoints, and the middleware of the site (its key set, gate tokens,
receipts). Tests seed through the APIs (`e2e/support/api.ts`: `baseline()` brings a policy into
force, `authoredSite()` does the same for a site without the SDK, `recordConsent()` records a
consent with its proof). Every test fails on a request to another origin, a violation of the
content security policy or an error in the page.

| File               | What it covers                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------ |
| `01-setup`         | Setup with the required privacy contact, variables and rights sections; German             |
| `02-policy`        | A reported version, who may decide, approval with variables, broken rules, diff, rejection |
| `03-authoring`     | Registering a site, the editor and its form, live validation, comparison while writing     |
| `04-findings`      | Findings, adding one to a declaration, the note for apps that own their policy, drift, CSP |
| `05-proof`         | From a record to its proof; replay, button, landing point, proof of read                   |
| `06-portal`        | Choices by category, granting with proof, withdrawing, keyboard, versions, GPC, read-only  |
| `07-requests`      | Export and erasure requests in the portal and in the admin dashboard                       |
| `08-admin-records` | Record search, export, the processing record, log verification                             |
| `09-deletion`      | Zones and deletion rules in the policy views and the editor form; guidance in the portal;  |
|                    | deletion tasks, marking done, an erasure that waits for them; the waiting counts           |

`SCREENSHOT_DIR=<dir>` saves a screenshot of each main view. `E2E_CORE_PORT` and `E2E_STUB_PORT`
move the two ports (default 8795 and 8796). Chromium must be installed for the Playwright
version in the catalog.

## Choices

Where the protocol is silent, core chose the simplest thing. The ones that change what a client
sees are also in PROTOCOL.md.

| Choice                                                                                                                 | Where                 |
| ---------------------------------------------------------------------------------------------------------------------- | --------------------- |
| A new version supersedes earlier `pending` versions at once; an `approved` one waits for its date                      | `policy/observe.ts`   |
| An approved version older than the one in force never comes into force; it is superseded                               | `policy/lifecycle.ts` |
| Approval compares again with the version in force now; the stored tier stays the one of the first comparison           | `policy/lifecycle.ts` |
| Rights sections are filled with the deployment's current values, not with a version's; approval keeps only needed ones | `policy/serve.ts`     |
| `observedAt` of a report is not used to order versions: core's clock is                                                | `routes/policy.ts`    |
| A consent may name any version that was in force at some time, not only the current one                                | `consents/record.ts`  |
| Grant state uses the protocol's default skew window (0), not `SKEW_WINDOW_SECONDS`                                     | `consents/state.ts`   |
| A `merged` event is recorded only through the merge endpoint; event intake refuses it                                  | `events/intake.ts`    |
| A withdrawal may name a declaration the policy has dropped                                                             | `events/intake.ts`    |
| An `answer` to a merge without conflicts is refused; a merge with nothing to carry is still recorded                   | `consents/merge.ts`   |
| A portal consent offers exactly what was switched on, and core signs its receipt with its own key                      | `user/portal.ts`      |
| A CSP violation is decided against the declarations in force when it is received, and both it and its finding are kept | `reports/intake.ts`   |
| Completing an erasure of everything deletes the party's proofs; an erasure of one declaration deletes none             | `requests/erasure.ts` |
| The privacy contact can be set per app; the app's contact then decides instead of the deployment's                     | `policy/settings.ts`  |
| A site without a named ask-again lead gets `P90D`, or `PT0S` when its validity is not longer than that                 | `admin/apps.ts`       |
| No validity shorter than a day is taken, unless the deployment lowers the limit (`MIN_VALIDITY_SECONDS`)               | `admin/apps.ts`       |
| Only the privacy contact of the task's app marks a deletion task done; every administrator reads the list              | `routes/deletion.ts`  |
| Completing an erasure by hand counts as the app's report: open deletion tasks still hold it                            | `requests/service.ts` |
| A status report without `tasks` keeps the number an earlier report named                                               | `requests/service.ts` |
| A deletion task for an erasure that is already completed is stored and does not open it again                          | `requests/tasks.ts`   |
| An erasure whose app reported completion is not polled again; it waits for its tasks only                              | `requests/service.ts` |
| A waiting message is retried by direct delivery from the scheduled run, not put back on the queue                      | `queue.ts`            |
| A dead letter is kept under the ID of its queue message; a message core cannot read is acknowledged, not kept          | `queue.ts`            |

## Limits

The limits of the whole system are collected in [ARCHITECTURE.md](../../ARCHITECTURE.md#known-limitations).
These are core's.

- **Erasure does not remove events.** A completed erasure of everything ends the grants and
  deletes the proofs. The consent records themselves stay in the hash-chained log: removing an
  entry would break the chain, and removing them soundly is not built. They hold the opaque ID,
  the choices and hashes, no text and no trace.
- **Archived rows stay in D1** (see "Archive").
- **A version in force cannot be withdrawn.** A wrong approval of a version that is in force
  is corrected by new content, which gets a new version. An approved version that still waits
  for its date can be taken back by the privacy contact: it is then `rejected`.
- **No rights texts are shipped.** The rights section of a jurisdiction is what the deployment
  writes in setup.
- **One locale per policy.** A version has the locale of its `PRIVACY.md`.
- **Record search by declaration is a scan** over the event bodies of the filtered rows.
- **Findings have no state beyond being there.** An administrator deletes a finding, and it
  comes back when seen again. There is no catalogue lookup. Reports are bounded: at most 2000
  distinct rows per app of drift, of violations and of findings of each source
  (`MAX_REPORT_ROWS`), and rows not seen for 90 days are removed by the scheduled run.
  `GET /admin/api/findings?source=csp` lists what browsers reported, which nobody verified, and
  `DELETE /admin/api/findings?app=…&source=csp` dismisses it in one step. The dashboard has no
  button for the bulk dismissal yet.
- **Request events an app submits are not tracked as requests.** They are stored (with a
  deadline of at most a month) and the app completes them itself. Requests filed in the user
  API, and request events of the middleware, get a row core follows.
- **Enqueueing is not transactional with the database write.** If the queue refuses a message
  after the write, a webhook or a notification is missing; apps find the change at their next
  scheduled sync, a pending version shows in the admin API, and an unannounced version in force
  is announced by the next scheduled run. A hand-over that was not enqueued leaves the request
  `pending`, visible in the admin API.
- **Consent sync, detection, storage adapter and dashboard panel plugins are not called.**
- **A dead letter that cannot be written to the database** is retried by the queue up to 100
  times and is lost after that, or when the queue's retention ends. The dead-letter queue has
  no dead-letter queue of its own.
- **Waiting messages are counted, not listed.** The admin API has no list of the single
  messages and no way to drop one. A waiting message names the parties it is about until it is
  delivered, also after an erasure.
- **Deletion tasks stay.** A task keeps the party's ID and the reference after it is done; an
  erasure of everything does not remove it. There is no way to reopen a task.
- **The periods of a row written through the store alone are not checked.** The admin API
  refuses a lead that is not shorter than the validity; `putApp` does not.
- **Core keeps no list of administrators.** Access or the identity provider decides who is one.
- **No rate limits** beyond the write budget of the user API.
