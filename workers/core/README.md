# @consentedge/core

The core Worker: it holds the event log, grants, digests, manifests and policy versions of a
deployment and answers the protocol's API. Hono for routing, Drizzle on D1 for storage, Valibot
for validation. Every protocol type, route, hash and digest comes from `@consentedge/schema`.

Built: storage and runtime migration; authentication of app servers, CI, administrators and
users; event intake, sync, entitlements; manifest submission, policy versions with approval and
scheduled publication; the admin API and the user API (JSON; the dashboards are separate);
data-subject requests; webhook delivery through the queue; a verified copy of old log entries in
R2; plugin registration; the deploy step; the two dashboards. Not built: the gate, detection,
rate limits. See "Limits" at the end.

How core fits into the system is in [ARCHITECTURE.md](../../ARCHITECTURE.md); what it speaks is in
[PROTOCOL.md](../../PROTOCOL.md). Labels such as "legal rule C9" are explained in ARCHITECTURE.md,
"Rule labels in comments".

## Commands

```sh
pnpm --filter @consentedge/core build        # the two dashboards, into dist/client
pnpm --filter @consentedge/core typecheck    # wrangler types, tsgo (Worker, then e2e), svelte-check
pnpm --filter @consentedge/core test         # builds; Worker tests in workerd; dashboard tests in Node
pnpm --filter @consentedge/core test:e2e     # Playwright against the Worker under wrangler dev
pnpm --filter @consentedge/core bench        # measurements; BENCH_SUBJECTS=100000 by default
pnpm --filter @consentedge/core db:generate  # after changing src/store/schema.ts
pnpm --filter @consentedge/core dev
pnpm --filter @consentedge/core run deploy   # needs CONSENTEDGE_D1_DATABASE_ID; see "Deployment"
```

## Layout

| Path                            | What it is                                                                                                             |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `src/index.ts`                  | Entry point: `fetch`, `queue`, `scheduled`, and the Durable Object exports                                             |
| `src/app.ts`, `src/deps.ts`     | `createApp(deps?)` assembles the Hono app from route modules; `defaultDeps()`                                          |
| `src/env.ts`, `src/config.ts`   | `CoreEnv` (bindings and per-request variables), `Deps` (injectable `fetch`, `send`, clock), `CoreConfig`               |
| `src/http/`                     | Protocol header, problem documents, error handlers, input parsing, `context()` and `withStore()`                       |
| `src/auth/`                     | `requireApp()`, `requireCi()`, `requireAdmin()`, `requireUser()`; OIDC verification; key-set cache; core's signing key |
| `src/routes/`                   | One module per group of endpoints: events, sync, entitlements, manifests, `admin.ts`, `user.ts`                        |
| `src/admin/`                    | The parts of the admin API: setup, apps and purposes, sections and policy versions, records, plugins                   |
| `src/user/`                     | Choices and version selection for the user API                                                                         |
| `src/policy/`                   | Document outlines, template variables, assembly, submission, lifecycle, the publish lock                               |
| `src/requests/`                 | Data-subject requests: filing, hand-over, status, deadline                                                             |
| `src/webhooks/`, `src/queue.ts` | Queue messages, signed calls to apps, delivery; the queue consumer                                                     |
| `src/scheduled.ts`              | The scheduled jobs                                                                                                     |
| `src/archive/`                  | Log segments in R2 and their check against the live log                                                                |
| `src/plugins/`                  | The plugin registry of this build, the generated module, the built-in SDM evidence export                              |
| `src/events/`                   | `intake` (screening a batch), `planAppend` (every row an append writes; pure), events core records                     |
| `src/log/chain.ts`              | Entry hashes of the hash-chained log and `verifyEntries` (pure)                                                        |
| `src/entitlements/`             | Decisions and prompts from stored state                                                                                |
| `src/store/`                    | The only place that may import Drizzle or touch D1. `Store` interface, D1 implementation, migration                    |
| `drizzle/`                      | Generated SQL migrations. Do not edit by hand                                                                          |
| `scripts/`                      | `bundle-migrations.mjs`, `generate-plugins.mjs`, `deploy.mjs` and its pure part `deploy-config.mjs`                    |
| `test/`, `bench/`               | Tests and measurements; `test/support/` has the harness, fixtures and policy helpers                                   |
| `src/routes/dashboards.ts`      | Serves the two dashboards from the static-assets binding, with their security headers                                  |
| `src/*/types.ts`                | What the admin and user APIs answer, as plain types without bindings: the dashboards import them                       |
| `dashboard/`                    | The admin and the user dashboard (Svelte 5, bits-ui, Vite). Its own README says how it is built                        |
| `e2e/`                          | End-to-end tests (Playwright), the stub for everything outside core, and the script that starts both                   |

To add endpoints: write a route module that returns a `Hono<CoreEnv>`, mount it in `src/app.ts`
after `app.use("/v1/*", withStore())` (or mount `withStore()` on your own path prefix), and put
your authentication middleware on its paths. Routes read `c.var.store`, `c.var.config`,
`c.var.deps` and, behind `requireApp()`, `c.var.caller` (`c.var.admin` behind `requireAdmin()`,
`c.var.user` behind `requireUser()`). Throw `HttpProblem` for errors. Admin endpoints go into a
module under `src/admin/` and are mounted in `src/routes/admin.ts`; user endpoints into
`src/routes/user.ts`.

## HTTP surface

All errors are `application/problem+json` (RFC 9457) built with `problem()`. Every response
carries `Consentedge-Protocol: 0`. Requests under `/v1/` must carry the header; elsewhere it may
be absent (browsers), but a value other than `0` is refused with `unsupported_protocol_version`.

| Endpoint                               | Auth                        | Answers                                                                                                 |
| -------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------- |
| `GET /`                                | none                        | `{ name, protocol }`. Does not touch the database                                                       |
| `GET /.well-known/jwks.json`           | none                        | Core's public keys. Does not touch the database                                                         |
| `POST /v1/events`                      | app token                   | `EventsBatchResponse`: `stored`, `duplicate` or `rejected` with a reason, per event                     |
| `GET /v1/sync/root`                    | app token                   | `SyncRootResponse` for the calling app                                                                  |
| `GET /v1/sync/buckets/:n`              | app token                   | `SyncBucketResponse` for the calling app                                                                |
| `GET /v1/subjects/:subject/events`     | app token                   | `SubjectEventsResponse`. Empty for a subject without events; 403 for another app's subject              |
| `GET /v1/entitlements?subject=&org=`   | app token                   | `EntitlementsResponse`                                                                                  |
| `GET /v1/entitlements/token?…`         | app token                   | `EntitlementTokenResponse`: the entitled purposes as a JWT signed by core                               |
| `POST /v1/apps/:app/manifests`         | CI token                    | `ManifestSubmitResponse`; 201 when versions were created, 200 for a repeat. See "Policy versions"       |
| `GET /v1/apps/:app/manifests/current`  | CI token or the app's token | `ManifestCurrentResponse`; 404 while nothing is published                                               |
| `GET /v1/apps/:app/manifests/base`     | CI token or the app's token | `ManifestBaseResponse`: what the next submission is compared with, and every purpose's highest revision |
| `GET /v1/apps/:app/policy-versions`    | CI token or the app's token | `PublishedPolicyVersionsResponse`: the version in force per document, locale and region                 |
| `GET /notice/:app`                     | none                        | The published privacy notice of an app, for people who are not users. See "Public notice"               |
| `POST /v1/policy-versions/:id/approve` | admin                       | `PolicyVersionApproveResponse`. Only the privacy contact                                                |
| `POST /v1/requests/:id/status`         | app token                   | The app reports the status of a request. See "Data-subject requests"                                    |
| `/admin/api/*`                         | admin                       | The admin API. See below                                                                                |
| `/user/api/*`                          | session                     | The user API. See below                                                                                 |
| `GET /admin/*`                         | none (Access in front)      | The admin dashboard: static files. 404 on other hostnames when `ADMIN_HOSTNAME` is set                  |
| `GET /user/*`                          | none                        | The user dashboard: static files. It opens its session with `#token=<identity token>`                   |

Problem documents for a refused token carry `code`: `missing_token`, `unknown_app`, or the
`AuthError` code from the schema package (`expired`, `lifetime_too_long`, `wrong_audience`,
`wrong_type`, `unknown_key`, `bad_signature`, `jwks_unavailable`, …). Validation problems carry
`issues: [{ path, message }]`; they name where, never what was sent.

### Authentication

An app server sends `Authorization: Bearer <JWT>` signed with EdDSA, type `consentedge-app+jwt`,
`iss` the app slug, `aud` core's origin, `exp` at most 5 minutes ahead. Core looks the app up by
`iss` and verifies against the key set at the app's `jwksUrl`. Key sets are cached in the isolate
and in KV (`JWKS_CACHE_TTL_SECONDS`). A token that names a key the cached set lacks makes core
load the set once more, but not if its copy is younger than 30 seconds. Only `https:` URLs are
loaded (`http:` for `localhost` and `127.0.0.1`); redirects are not followed.

Core's own key is the secret `SIGNING_KEY`, an Ed25519 private JWK as JSON
(`{"kty":"OKP","crv":"Ed25519","x":"…","d":"…"}`). The key ID is `kid` if the JWK has one,
otherwise its RFC 7638 thumbprint. To rotate, set a new secret and put the old public key into
`RETIRED_PUBLIC_KEYS` (a JWKS document) while tokens signed with it may still be in use.

### Event intake

A malformed event refuses the whole batch (`invalid_event`, 422). Well-formed events are checked
one by one, in this order (`screen` in `src/events/intake.ts`): `foreign_app` (subject, actor or
purpose of another app), `origin_not_allowed` (an app server records origin `app` only),
`missing_authority`, `not_the_data_subject` (`granted` for a person by anybody else; legal rule
C9), `not_acceptable` (`accepted` for the privacy notice; N2), `in_the_future` (`occurredAt`
ahead of now by more than the skew window), `unknown_purpose` (no manifest of the app ever
declared the purpose; or the app has no policy version of the document), `deadline_too_late` (a
request event whose deadline is more than 31 days after it; R1), and `wrong_instrument`
(`granted` or `withdrawn` for a purpose that does not run on consent in the published manifest,
`objected` for one that cannot be objected to). The three rules about who may record what are
`recordRefusal` in the schema package, which the SDK and the user API apply as well. `in_the_future` and `unknown_purpose` may pass, and the SDK offers such an event again;
the others are final. A rejected event is not stored, so the app must not count it in its own
digests.

Device subjects have no app in their ID. Core keeps them per calling app: the same device ID, even
the same event, may be stored by two apps, and neither sees the other's.

### CI, administrators and users

**CI** (`POST /v1/apps/:app/manifests`) sends a GitHub Actions OIDC token as a bearer token:
RS256, verified against the issuer's key set (cached like an app's), `iss` the configured issuer,
`aud` core's origin (or `CI_OIDC_AUDIENCE`). Its `repository` (compared without case), `ref` and,
if the rule names one, `environment` must match one of the app's trust rules. A rule can also pin
GitHub's `repositoryId` and `ownerId` (the token's `repository_id` and `repository_owner_id`):
a repository name can be registered again by somebody else after a rename or deletion, the IDs
cannot. The read-only
routes (`manifests/current`, `manifests/base`, `policy-versions`) ask less: a token from the repository of one of
the app's rules is enough, on any ref, because a pull request's check runs on `refs/pull/…` and
has to compare its change with what is published (`verifyCi` in `src/auth/ci.ts`). Refusals: 401 with
`code` (`missing_token`, `wrong_issuer`, `wrong_audience`, `expired`, `bad_signature`,
`invalid_claims`, …), 403 `untrusted_workflow`, 404 for an unknown app. In a workflow:
`permissions: id-token: write`, and request the token with core's origin as audience.

**Administrators** send a Cloudflare Access JWT in `Cf-Access-Jwt-Assertion`, or an OIDC ID token
as a bearer token. Issuer, audience and key set URL are the variables `ADMIN_JWT_ISSUER`,
`ADMIN_JWT_AUDIENCE` and `ADMIN_JWKS_URL`. Unless all three are set, every admin request is
refused with 403 `admin_not_configured`. With `ADMIN_HOSTNAME` set, the admin API answers 404 on
any other hostname. The administrator's identity is the token's `email` in lower case, unless
the token says `email_verified: false`, or else its `sub`; the kind is kept with it. Core keeps
no list of administrators: who gets a token is decided by Access or the identity provider. One
identity is special, the privacy contact (see "Setup").

With Access the browser authenticates by a cookie, so every request to the admin API that
changes something must show that the dashboard sent it: `Sec-Fetch-Site`, if present, must be
`same-origin`; `Origin`, if present, must be core's own; and a body must be
`application/json`, which a cross-site form cannot send (403 `cross_site_request`). Clients
that are not browsers send neither header and are not affected. Set the Access cookie to
`SameSite=Strict` as well.

**Users** arrive with the identity token their app minted (`signIdentityToken`): `iss` the app,
`sub` the acting person, `sbj` the subject, `auth` the authority scopes, optional `org`, `exp` at
most 5 minutes ahead, `jti`, and `aud`, which must be this core's origin (401 `wrong_audience`
otherwise: a token minted for another deployment that knows the same app opens no session
here). An identity token is accepted once: its `jti` is kept in the table
`seen_tokens` until it has expired, and a second use is refused with 401 `replayed`. Because a
dashboard makes many requests, `POST /user/api/session` exchanges the identity token for a session
token that core signs itself (type `consentedge-session+jwt`, same claims, lifetime
`USER_SESSION_TTL_SECONDS`, 15 minutes by default). Every other user endpoint takes the session
token as a bearer token. The session is not stored; it ends when it expires or the app is removed.
Authority is the app's assertion: core checks the scopes in the token, not memberships.

## Policy versions

### Submission

`POST /v1/apps/:app/manifests` takes `{ manifest, sections: [{ hash, text }], tier, effectiveAt? }`.
In order:

1. The manifest is validated with `validateManifest`; it must belong to `:app`.
2. Each section's `hash` must be `hashSection(text)`. The text is stored normalised, by hash,
   with owner `app`.
3. The minimum tier is computed with `computeMinimumTier` against the **base**: the manifest
   behind the app's approved versions that take effect last, or else the published manifest. A
   violated revision rule is refused (`invalid_manifest`, `code: "revision_rule"`), a declared
   tier below the minimum too (`tier_too_low`, with `declared`, `minimum`, `reasons`).
4. Policy versions are assembled (below) and stored as `pending`. The app's other pending
   versions are rejected with `rejectedBy: "superseded"`. Approved versions stay.
5. `effectiveAt` defaults to now and is moved forward to the latest effective date among the
   app's approved versions, so a change cannot overtake the change it is based on.

Submitting the manifest that is the base again creates nothing and answers 200 with that
manifest's versions. Refusals of kind `invalid_manifest` carry a `code`: `invalid` (with
`issues`), `app_mismatch`, `section_hash_mismatch`, `missing_section`, `no_document`,
`unresolved_variable` (with `variables`), `revision_rule` (with `errors`).

### Assembly

A version is assembled when it is created, never at request time. `src/policy/documents.ts` decides which sections make up which document:

- A purpose's section goes into the document its instrument is about: `contract` into `terms`,
  `processor_agreement` into `processing_agreement`, `confidentiality_terms` into `data_use`.
- The section of every purpose of class `personal` also goes into `privacy_notice`, and so does
  the section of a purpose that belongs to no other document.
- Deployer and catalogue sections are placed through the admin API: a document, optionally one
  app, a locale and regions, `before` or `after` the app's sections, and a sort order.
- One version is created per document, locale and region of the deployment (settings `locales`
  and `regions`, default `en` and `EU`) that has at least one matching section. A section or
  placement without `locale` or `regions` matches all.

Template variables (`{{controller.name}}`) are resolved at assembly from the deployment's
`variables` setting plus `app.id`. The resolved text is stored as a section of its own with
`source` pointing at the hash of the text as written; the version lists the resolved hash. A
variable without a value refuses the assembly. Events keep naming the hash the manifest names;
`getSectionsBySource` and the `source` column connect the two.

Deployer sections change without a manifest. `POST /admin/api/apps/:app/policy-versions` with
`{ tier, effectiveAt? }` assembles new pending versions from the base manifest and the sections
as they are now.

### Tier and revision of a version

- A version's **tier** is the declared tier if its document changed in any locale or region (a
  list of section texts differs from the published version for the same locale and region, or
  the declaration of a purpose that belongs to the document changed, whether or not that purpose
  has a section there), otherwise `editorial`. All versions of one document in a submission get
  the same tier. The first version of a document is at least `additive`.
- A document's **revision** starts at 1 and is raised by one when a submission with a version
  of tier `breaking` for that document is published. Versions of one submission share the
  revision. The revision is final at publication; before that the stored value is a forecast.
  (The schema package leaves this rule to core.)
- **Removed purposes.** Core remembers the highest revision every purpose ever had in a
  published manifest and passes it to `computeMinimumTier` as `history`: a purpose that was
  removed and is declared again is a breaking change and must start above it.
- Effects (protocol §4): `editorial` versions cause no prompt. `additive` and `breaking` ones
  cause a notice prompt until the subject has seen the version. A `breaking` change of a purpose
  raises the purpose's revision in the manifest, so grants for the old revision read `outdated`
  as soon as the manifest is in force; a `breaking` version of a document raises the document's
  revision, so acceptances must be repeated.

### Lifecycle and publication

`pending → approved → published`, or `pending → rejected`. Approval and rejection are the privacy
contact's alone, are compare-and-set in the store, and answer `invalid_transition` (409) for any
other move. Every version needs approval, editorial ones too.

The versions one submission creates (every document, locale and region of one manifest at one
effective date) are a **batch**, and a batch comes into force as a whole or not at all: the
manifest declares what the texts describe. Rejecting one version rejects the versions that await
a decision with it; a version of a batch with a rejected or superseded member can no longer be
approved (`batch_rejected`), and an approved one of such a batch is never published.

A scheduled run (every five minutes; `POST /admin/api/publish` does the same on request)
publishes the batches whose versions are all approved and whose `effectiveAt` has come, oldest
first, behind the `PublishLock` Durable Object, which runs one publication at a time. For each
batch, in one database transaction:

1. Its versions become `published` with their document revision.
2. If the batch belongs to another manifest than the app's published one, that manifest comes
   into force, and with it the purpose revisions it declares.
3. Purposes the deployment has no setting for get one: required purposes are enabled, optional
   ones start switched off. Existing settings are never changed.

Then a `policy.published` webhook (with the version's tier and the document's `noticeFrom`) is
enqueued for every published version that has not been announced, including those of an earlier
run that failed before it got there: the announcement is a column of the version, not a step
that can be skipped.

## Admin API

Base path `/admin/api`. JSON in and out, problem documents for errors, `Cache-Control: no-store`.
The protocol header is not required. Validation errors are 400 `invalid_request` with `issues`.

| Endpoint                                                            | What it does                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /session`                                                      | `{ identity }` of the caller                                                                                                                                                                                                                                               |
| `GET /setup`                                                        | Setup status: `{ complete, missing, checks: [{ id, ok, required, detail }], settings: { privacyContact, locales, regions, variables }, identity, isPrivacyContact }`. `complete` is false until a privacy contact is named; the dashboard shows its banner from this       |
| `PUT /setup`                                                        | `{ privacyContact (required), locales?, regions?, variables? }`. Members left out keep their value. Answers the new status                                                                                                                                                 |
| `GET /apps`                                                         | `{ apps }`                                                                                                                                                                                                                                                                 |
| `GET /apps/:app`                                                    | `{ app, manifest: { hash, publishedAt } \| null }`                                                                                                                                                                                                                         |
| `PUT /apps/:app`                                                    | Creates (201) or replaces (200): `{ jwksUrl, baseUrl?, ciTrust?: [{ repository, ref, environment?, repositoryId?, ownerId? }] }`. URLs must be `https:`                                                                                                                    |
| `DELETE /apps/:app`                                                 | Removes the registration (204) of an app without records. An app with events, requests or manifests keeps its registration (409 `app_has_records`): whoever registered the slug again would read the earlier app's records                                                 |
| `GET /purposes?app=`                                                | `{ purposes: [{ app, purpose, instrument, class, owner, optional, revision, enabled, updatedAt }] }` from the published manifests                                                                                                                                          |
| `PUT /purposes`                                                     | `{ purpose, enabled }`. The app is poked (`sync.poke` without subjects), so that it reads the switches again                                                                                                                                                               |
| `GET /sections`                                                     | Deployer and catalogue sections: `{ sections: [{ id, owner, app, document, locale, regions, position, sort, hash, text, variables }] }`                                                                                                                                    |
| `POST /sections`, `PUT /sections/:id`                               | `{ document, text, owner?, app?, locale?, regions?, position?, sort? }`. Defaults: `deployer`, every app, every locale and region, `after`, 0                                                                                                                              |
| `DELETE /sections/:id`                                              | Removes the placement (204). Published versions keep their text                                                                                                                                                                                                            |
| `POST /apps/:app/policy-versions`                                   | `{ tier, effectiveAt? }`: assembles pending versions from the base manifest and the current sections (201). Privacy contact only: it supersedes what is pending and chooses the tier                                                                                       |
| `GET /policy-versions?app=&state=&document=`                        | `{ policyVersions }`: rows with `id`, `app`, `version`, `state`, `tier`, `revision`, `createdAt`, `approvedAt`, `approvedBy`, `publishedAt`, `rejectedAt`, `rejectedBy`                                                                                                    |
| `GET /policy-versions/:id`                                          | `{ policyVersion }`: the row plus `sections: [{ hash, text, owner, source }]` in document order and `manifestInfo: { commit, tier, minimumTier }`                                                                                                                          |
| `POST /policy-versions/:id/approve`, `…/reject`                     | Privacy contact only (403 `not_privacy_contact`, `privacy_contact_missing`); 409 `invalid_transition`                                                                                                                                                                      |
| `POST /publish`                                                     | Publishes what is due now: `{ published: [ids] }`                                                                                                                                                                                                                          |
| `GET /events?app=&subject=&purpose=&type=&from=&to=&limit=&cursor=` | Record search in log order: `{ entries: [{ seq, app, receivedAt, event }], next }`. `from`/`to` bound `occurredAt`; pass `next` as `cursor`; `limit` at most 500                                                                                                           |
| `GET /export?subject=&app=`                                         | A subject's records as a JSON download: `{ subject, app, exportedAt, digest, events, grants, requests }`. `app` is needed for device subjects                                                                                                                              |
| `GET /requests?app=&subject=&status=&open=1&overdue=1&limit=`       | `{ requests, overdue }`: requests sorted by deadline, each with `overdue`; `overdue` counts all overdue ones                                                                                                                                                               |
| `GET /requests/:id`                                                 | `{ request }`                                                                                                                                                                                                                                                              |
| `POST /requests/:id/retry`                                          | Hands a pending or failed request to the app again (202)                                                                                                                                                                                                                   |
| `POST /requests/:id/complete`                                       | Marks a request fulfilled by hand and records `request_completed`                                                                                                                                                                                                          |
| `GET /log/verify?after=&limit=&archive=deep`                        | `{ verification, head, archive, checkpoint }`: a stretch of the hash chain verified, the log's head, the archive checked against the log, and the log compared with the last signed checkpoint                                                                             |
| `GET /ropa?app=`                                                    | The record of processing activities (legal rule R2): `{ generatedAt, controller, privacyContact, manifests, activities: [{ app, purpose, instrument, class, owner, optional, revision, enabled, data: [{ item, operations }], recipients, retention, stores, section }] }` |
| `GET /plugins`                                                      | `{ plugins: [{ id, kind, title, apiVersion, config, configSchema }] }`; `configSchema` is JSON Schema for the settings form                                                                                                                                                |
| `PUT /plugins/:id/config`                                           | Validates the body with the plugin's schema and stores it                                                                                                                                                                                                                  |
| `GET /evidence`, `GET /evidence/:id`                                | Evidence exports of this build, and one export's document. Built in: `sdm`                                                                                                                                                                                                 |

### Setup

The privacy contact is the identity of the person who approves policy versions: an email
address, which matches a verified `email` claim without regard to case, or `sub:<subject>`,
which matches the `sub` claim exactly. Like is compared with like, so nobody becomes the privacy
contact by a subject that reads like the contact's address.
Any administrator can name the first one. After that only the privacy contact can name another,
change the locales, regions and template variables, or assemble policy versions in the
dashboard: otherwise approval would be worth no more than admin access. If the privacy contact loses access,
change the row `privacy_contact` in the table `settings` by hand. `variables` holds the values of
template variables (`controller.name`, `controller.address`, …); names starting with
`controller.` also appear in the record of processing activities.

The detail of a policy version (`GET /policy-versions/:id`) also carries what a reviewer compares
it with: `previous: { id, effectiveAt, publishedAt, sections } | null`, the published version of
the same document, locale and region that it replaces (for a published version, the one before
it), and `reasons`, the `TierReason`s of `computeMinimumTier` between the manifests behind the
two (empty when both come from the same manifest, as after a change of deployer sections only).

## User API

Base path `/user/api`. JSON, `Cache-Control: no-store`, no protocol header required. All but the
first endpoint take the session token.

| Endpoint                                            | What it does                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /session`                                     | Bearer: the app's identity token. Answers 201 `{ token, expiresAt, app, actor, subject, org, authority }`                                                                                                                                                                                                                                                      |
| `GET /session`                                      | The same without the token                                                                                                                                                                                                                                                                                                                                     |
| `GET /choices?locale=&region=`                      | `{ subject, org?, manifest, purposes, prompts, evaluatedAt }`. Each purpose: `purpose`, `instrument`, `class`, `owner`, `optional`, `revision`, `enabled`, `entitled`, `reason`, `grant: { state, revision, occurredAt } \| null`, `canChange`, `refusal`, `data`, `recipients`, `retention`, `section: { hash, text } \| null` (the published, resolved text) |
| `POST /choices`                                     | `{ purpose, granted, policy?, context? }`: records `granted` or `withdrawn` (201 `{ event, purpose, granted }`)                                                                                                                                                                                                                                                |
| `GET /documents?locale=&region=`                    | The version in force of each document: `id`, `document`, `locale`, `region`, `revision`, `tier`, `effectiveAt`, `publishedAt`, `acceptance` (`accepted`, `outdated`, `none`), `acceptedRevision`, `sections: [{ hash, text }]`                                                                                                                                 |
| `GET /documents/:document/versions?locale=&region=` | The document's published versions, newest first                                                                                                                                                                                                                                                                                                                |
| `GET /policy-versions/:id`                          | One published version of the session's app with its text                                                                                                                                                                                                                                                                                                       |
| `POST /acceptances`                                 | `{ policy, subject?, context? }`: records `accepted` at the document's revision, for the session's subject or, with `subject`, for the session's organisation (see the rules). Authority `terms.accept`; 409 `superseded` if a newer version is in force                                                                                                       |
| `POST /objections`                                  | `{ purpose, policy?, context? }`: records `objected` for a `legitimate_interest` or `source_terms` purpose (201 `{ event, purpose, objected }`). Authority `privacy.manage`                                                                                                                                                                                    |
| `POST /notices`                                     | `{ policy, context? }`: records `notice_shown`                                                                                                                                                                                                                                                                                                                 |
| `GET /requests`, `GET /requests/:id`                | The subject's requests. Reading one asks the app for its status and passes on a download link, which core does not store                                                                                                                                                                                                                                       |
| `POST /requests`                                    | `{ kind: "export" \| "erasure", purpose? }` (purpose for erasure only). Authority `data.request`                                                                                                                                                                                                                                                               |
| `GET /records`                                      | The subject's own events                                                                                                                                                                                                                                                                                                                                       |

Rules:

- **Who may consent** (`src/user/choices.ts`; legal rule C9). Authority `consent.manage` is
  needed. For a purpose whose data belongs to a person, the subject must be the acting person: an
  organisation admin cannot consent for a member, nobody for another person. For a purpose whose
  data belongs to an organisation, the subject must be an organisation. Refusals are 403 with
  `code`: `not_the_data_subject`, `organisation_required`, `missing_authority`, `not_consent`,
  `device_subject`. `GET /choices` reports the same as `canChange` and `refusal`, and leaves out
  consent prompts the session cannot answer.
- **Who may object** (`objectionRefusal` in `src/user/choices.ts`). Only purposes whose
  instrument is `legitimate_interest` or `source_terms` can be objected to; the authority is
  `privacy.manage`; who speaks for whom follows the rules of consent. Refusals are 403 with
  `code`: `not_objectable`, `missing_authority`, `device_subject`, `not_the_data_subject`,
  `organisation_required`. `GET /choices` reports `canObject` and `objectionRefusal` per purpose
  (`already_objected` once it happened). An objection is not undone in the user API.
- **Acceptance for an organisation.** A session whose identity token names an organisation
  (`org`) and carries `terms.accept` may send `subject: <that organisation>` to
  `POST /acceptances`. The event's subject is then the organisation and its actor the person:
  the app vouched that the person may accept for it (protocol section 9: core does not verify
  memberships). Any other `subject` is refused with 403 `not_the_organisation`. An app must
  therefore not assert `terms.accept` together with `org` for a member who may not bind the
  organisation. `GET /documents` reports the organisation's state per document as
  `organisation: { subject, acceptance, acceptedRevision } | null`, and `GET /choices` names per
  purpose the `document` its instrument rests on and the `party` (`subject` or `organisation`)
  whose condition failed.
- **Withdrawing is always possible**; granting needs the purpose to be enabled (409
  `purpose_disabled`). A consent within the skew window after the subject's own withdrawal or
  objection is refused with 409 `withdrawn_recently` and `retryAt`: by protocol section 6 the
  withdrawal would win, so the event would be recorded and not count. The user dashboard shows
  the time from which the purpose can be switched on again.
- **Version shown.** Per document the newest published version of the variant that fits best:
  the requested locale and region; the requested locale in the deployment's first region, then
  in any; the deployment's first locale likewise.
- **Reading follows writing.** `GET /requests` and `GET /requests/:id` (which passes on the
  download link of an export) need the authority `data.request`, and for a person subject the
  session's actor must be that person, as for filing. `GET /records` needs the actor to be the
  subject or to act for the session's organisation.
- **Requests.** An erasure for one purpose names a purpose of the app's published manifest (404
  otherwise). A new request is refused while one of the same kind is open for the subject (409).
  A download link from the app is passed on only if it is an `https:` URL (`http:` on the local
  machine).
- **Write budget.** A session's subject may record 60 events per hour through the user API
  (`USER_WRITES_PER_HOUR` in `src/routes/user.ts`, a constant, not a variable; 429 afterwards), and a notice that was recorded for a policy version is not
  recorded again: no signed-in user can fill the log.
- **What core records** carries `origin: "core"`, the session's actor and authority, and for
  grants the purpose's revision, the section hash from the manifest and the policy version: the
  one the client names, or the privacy notice in force for the user's locale and region. After storing it core
  enqueues `sync.poke` for the subject.
- Sessions for device subjects can read but record nothing: a device has no actor.

## Public notice

`GET /notice/:app?locale=&region=` serves the published privacy notice of an app as a plain HTML
page: no sign-in, no script, nothing recorded (legal rules N1, N5). It is for people whose data
is processed and who are not users. They have no subject ID, so their objection cannot be an
event; the page names where to send it, from the deployment variable `privacy.contact` or
`controller.email`. Handling such an objection is the deployer's.

## Dashboards

Core serves two single-page apps as static files through the `ASSETS` binding
(`wrangler.jsonc`, `assets`; `run_worker_first`, so `src/routes/dashboards.ts` answers every
request): the admin dashboard under `/admin/` and the user dashboard under `/user/`. Each is a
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
- **User.** The app links to `/user/#token=<identity token>` (optionally `?lang=de&region=EU`).
  The page removes the fragment, exchanges the token at `POST /user/api/session` and keeps the
  session token in memory. No cookie, no storage: reloading ends the session.
- **Build.** `pnpm build` must run before `wrangler dev`, the tests and a deploy; the `dev`,
  `test`, `test:e2e` and `deploy` scripts do it.

## Data-subject requests

1. `POST /user/api/requests` records `request_export` or `request_erasure` with a deadline one
   calendar month ahead (`oneMonthAfter`; legal rule R1), stores the request as `pending`, and
   enqueues two messages: the hand-over, and the `request.created` webhook.
2. The queue consumer sends a signed `POST /export` or `POST /erase` to the app with
   `{ request, subject, purpose?, deadline }`. The app's answer `{ id }` makes the request
   `in_progress`. A refusal is retried by the queue.
3. Completion reaches core in either of two ways, both ending in `applyStatus`:
   - **Polling.** The scheduled run, and `GET /user/api/requests/:id`, send a signed
     `GET /requests/{id}` to the app.
   - **Report.** The app calls `POST /v1/requests/:id/status` (`:id` is core's request ID) with
     its app token and the document it would answer a poll with:
     `{ id, kind, status, completedAt?, download? }` (`ROUTES.requestStatus`,
     `RequestStatusReportSchema`). Core keeps the report's `id` as the ID under which the app
     tracks the request if the hand-over has not stored one, so that it can still ask the app
     for the download link. The SDK reports every finished request this way.
4. `completed` records `request_completed` (origin `core`, no actor) and is final. `failed` shows
   in the admin API, where the request can be handed over again. `completedAt` from the app is
   used only if it lies between the request's creation and now.

A request is `overdue` while it is not completed and its deadline has passed. An app without a
base URL leaves its requests `pending`; the deployer fulfils them and calls
`POST /admin/api/requests/:id/complete`.

## Webhooks and the queue

Nothing in a request handler calls an app. Handlers enqueue; `handleQueue` (`src/queue.ts`)
delivers. Two kinds of message: a webhook (`sync.poke`, `policy.published`, `request.created`)
and the hand-over of a request. A webhook is a `POST` to `<baseUrl>/webhooks` with the envelope
`{ v, id, sentAt, type, … }`; `id` is the same on every attempt. Every call to an app carries
`Consentedge-Signature` (`signRequest`: method, URL and body hash, issuer core's origin, audience
the app); the app verifies it against `/.well-known/jwks.json`.

Each message is settled on its own. Delivered, or nobody to deliver to (app removed, no base URL,
unreadable message): acknowledged. Otherwise retried after 30 seconds, doubling up to an hour;
after `max_retries` (8) the platform moves it to the dead-letter queue `consentedge-webhooks-dlq`,
which has no consumer. A lost webhook loses nothing but time: apps also sync on a schedule.

The signature's issuer is core's origin. A request knows it; the scheduled run does not. Set
`CORE_ORIGIN`, or webhooks of scheduled publications wait in the queue and status polls are
skipped. The setup status shows this as the check `core_origin`.

## Scheduled jobs

`runScheduled` (`src/scheduled.ts`), every five minutes, each job on its own: publish due policy
versions; poll the apps about requests in progress (50 per run) and hand over again the
requests that never reached their app; archive; sign a checkpoint of the log head; forget
expired token IDs and write budgets.

## Log checkpoints

The hash chain shows a changed entry, but not entries missing at the end, and whoever can write
the table can compute a new chain. The scheduled run therefore signs the head of the log
(`{ seq, hash, at }`, with core's key, `typ: ce-log-checkpoint+jwt`) and keeps it in the archive
bucket as `log/checkpoint.jwt`, outside the database. `GET /admin/api/log/verify` answers
`checkpoint`: `ok`, `none`, `truncated` (the log ends before the checkpoint), `rewritten` (the
entry at that position has another hash) or `invalid` (not signed by this deployment). A log
that no longer matches gets no new checkpoint. Verification also compares the columns the store
indexes events by (`subject`, `type`, `purpose`, `occurred_at`) with the stored event
(`column_mismatch`). Entries removed after the last checkpoint cannot be seen, and somebody who
holds both the database and the bucket and the signing key can forge all of it.

## Archive

With `ARCHIVE_AFTER_DAYS` set, the scheduled run writes log entries older than that to R2 in
segments of 1,000 (`log/v0/<from>-<to>.ndjson`, one entry per line), each verified as a chain
before it is written, and records each segment in `archive_segments` with the entry hash before
it and at its end. `GET /admin/api/log/verify` checks those anchors against the live log; with
`archive=deep` it also reads every object, compares its hash and verifies its chain. A log that
was rewritten or cut within the archived stretch no longer matches.

**The archived rows are not deleted from D1.** Sync, the idempotency of `POST /v1/events` and
the recomputation of grants and digests on every append read a subject's complete events from
the database. Deleting soundly needs those three to read archived events too; that is not built.
Today the archive is a verified copy and an anchor, not a way to stay under D1's size limit.

## Plugins

Interfaces are in `@consentedge/plugin-api`. The plugins of a build are the built-in ones plus
`src/plugins/plugins.generated.ts`, which `scripts/generate-plugins.mjs` writes from the build
variable `CONSENTEDGE_PLUGINS` (module specifiers, comma-separated; each module default-exports a
plugin or an array). The committed file registers nothing. Core uses evidence exports
(`/admin/api/evidence`) and plugin configuration (`/admin/api/plugins`). The other kinds
(storage adapter, detection source, notifier, consent sync, dashboard panel) are interfaces only:
nothing in core calls them yet. Built in: `sdm`, which lists the seven protection goals of the
Standard-Datenschutzmodell with the mechanisms that serve each and a few facts about the
deployment.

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
`AppStore`, `PolicyStore`, `EventStore`, `SettingsStore`, `RequestStore`, `TokenStore` and
`ArchiveStore`. The rest of core, tests included,
seeds and reads through it.

| Table                | Content                                                                                                          |
| -------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `apps`               | Slug, JWKS URL, endpoint base URL, CI trust rules (JSON)                                                         |
| `manifests`          | Manifest by hash, with declared and minimum tier, submission and publication time                                |
| `purposes`           | Every purpose an app ever declared (filled by `saveManifest`); intake checks against it                          |
| `sections`           | Section text by hash, with owner; `source` for a text rendered from a template                                   |
| `section_placements` | Where deployer and catalogue sections go: document, app, locale, regions, position, order                        |
| `policy_versions`    | The version object, state, tier, document revision, effective date, approval                                     |
| `events`             | The log: position, event ID, app, the event as canonical JSON, previous and own entry hash                       |
| `grants`             | Deciding event per app, subject and purpose                                                                      |
| `digests`            | Subject digest per app and bucket                                                                                |
| `digest_buckets`     | Bucket digest per app                                                                                            |
| `requests`           | Data-subject requests with deadline, status, the app's ID and the two event IDs                                  |
| `settings`           | Deployment settings as key and JSON value: `privacy_contact`, `locales`, `regions`, `variables`, `plugin_config` |
| `seen_tokens`        | IDs of identity tokens already used, until they expire                                                           |
| `write_budgets`      | Events recorded per subject and hour through the user API                                                        |
| `archive_segments`   | Stretches of the log written to R2, with their anchor hashes                                                     |
| `purpose_settings`   | Which purposes the deployment enabled. No row means not enabled                                                  |

Things to know:

- **Lifecycle changes are compare-and-set.** `transitionPolicyVersion(id, from, to)` and
  `updateRequest(id, patch, expect)` change a row only if it is still in the expected state.
  `putPolicyVersion` is a plain upsert and is used for new rows only.
- **Bulk statements use `json_each`.** D1 allows 100 bound parameters per statement, so lists and
  rows travel as one JSON parameter (`jsonList`, `jsonRows`, `statement` in `src/store/d1/db.ts`).
  A batch of 500 events costs the same seven statements as a batch of one.
- **Drizzle cannot batch raw SQL that has parameters** (0.45: `SQLiteRaw` has no prepared
  statement to bind). Those batches go to the D1 client directly, `db.$client.batch`.
- **Appends are optimistic.** `appendEvents` reads a snapshot in one batch, plans all rows
  (`planAppend`), and writes them in a second batch, which D1 runs as a transaction. Log positions
  are explicit and consecutive, so if another writer appended in between, the insert collides on
  the position, the transaction rolls back and the append is planned again after a short random
  wait (up to 24 times, then `StoreBusyError`, answered as 429 with `Retry-After`). The same
  collision catches an event ID stored concurrently.
- **Stored grants hold the deciding event's type** (`granted`, `withdrawn`, `objected`) and its
  revision. Whether a grant is for the current revision is decided when reading, because the
  current revision changes when a manifest is published. The skew window in force at the time of
  the append is baked into the stored grant.
- **The log is one chain for the deployment**, across apps. `store.verifyLog({ after, limit })`
  checks a stretch: positions without gaps, each entry naming the previous entry's hash, each
  stored event hashing to its ID, each entry hash right. It cannot notice entries cut off the end;
  for that, record `store.logHead()` somewhere else from time to time.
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
release.

## Configuration

`wrangler.jsonc` is generic. IDs in it are placeholders for local development and tests.

| Name                                                       | Kind            | Meaning                                                                                                                                                                                            |
| ---------------------------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SIGNING_KEY`                                              | secret          | Core's Ed25519 private JWK                                                                                                                                                                         |
| `CORE_ORIGIN`                                              | variable        | Core's public origin: `aud` of app tokens, issuer of what core signs. Empty: the origin of the request, and no origin at all for scheduled work                                                    |
| `SKEW_WINDOW_SECONDS`                                      | variable        | Skew window of the protocol's grant rule. Default 300                                                                                                                                              |
| `ENTITLEMENT_TOKEN_TTL_SECONDS`                            | variable        | Lifetime of entitlement tokens. Default 60                                                                                                                                                         |
| `JWKS_CACHE_TTL_SECONDS`                                   | variable        | Lifetime of cached key sets (apps, CI, admin), at least 60. Default 300                                                                                                                            |
| `RETIRED_PUBLIC_KEYS`                                      | variable        | JWKS document of retired public keys to keep publishing                                                                                                                                            |
| `USER_SESSION_TTL_SECONDS`                                 | variable        | Lifetime of user sessions, 60 to 3600. Default 900                                                                                                                                                 |
| `ADMIN_JWT_ISSUER`, `ADMIN_JWT_AUDIENCE`, `ADMIN_JWKS_URL` | variables       | The admin sign-in. All three, or the admin API is closed. For Access: `https://<team>.cloudflareaccess.com`, the application's AUD tag, `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs` |
| `ADMIN_HOSTNAME`                                           | variable        | If set, the admin API answers on this hostname only                                                                                                                                                |
| `CI_OIDC_ISSUER`, `CI_OIDC_JWKS_URL`, `CI_OIDC_AUDIENCE`   | variables       | CI tokens. Defaults: GitHub Actions, `<issuer>/.well-known/jwks`, core's origin                                                                                                                    |
| `ARCHIVE_AFTER_DAYS`                                       | variable        | Age from which log entries are copied to R2. Empty or 0: off                                                                                                                                       |
| `DB`                                                       | D1              | The store                                                                                                                                                                                          |
| `MIGRATION_LOCK`, `PUBLISH_LOCK`                           | Durable Objects | Serialise schema migration and the publication of policy versions                                                                                                                                  |
| `CACHE`                                                    | KV              | Caches only (key sets, plugin caches)                                                                                                                                                              |
| `WEBHOOK_QUEUE`, `WEBHOOK_DLQ`                             | Queues          | Webhook delivery and request hand-over, and the dead-letter queue                                                                                                                                  |
| `ARCHIVE`                                                  | R2              | Log segments and the signed log checkpoint                                                                                                                                                         |
| `ASSETS`                                                   | Static assets   | The two dashboards, built into `dist/client`                                                                                                                                                       |

The cron trigger `*/5 * * * *` runs the scheduled jobs.

Set `CORE_ORIGIN` when core is reachable under more than one hostname; otherwise a token is
accepted for whichever hostname the request arrived on.

## Tests

Tests run in workerd through `@cloudflare/vitest-plugin` against real local D1, KV, queues, R2 and
the Durable Objects. Nothing stands in for a binding. `vitest.shared.ts` generates every key for
each run (core's signing key, the test apps' keys, RSA keys for CI and the admin sign-in) and
answers the network:

- `https://<app>.test` is a test app: its key set, and the endpoints an app implements
  (`/webhooks`, `/export`, `/erase`, `/requests/:id`). It verifies core's signature on every call
  as an app would and remembers what it received; `received()`, `controlApp()` and
  `waitForReceived()` in the harness read and steer it. Webhooks reach it through the real local
  queue and its consumer.
- `https://ci.test` and `https://access.test` publish the key sets of the two identity providers.

The app servers are shared by all test files of a run, so a file that looks at what an app
received uses an app of its own (`app-flow`, `app-policy`, `app-hooks`, `app-requests`,
`app-user`, `app-admin`). `createApp({ fetch, send, now })`, `handleQueue(batch, env, ctx, deps)`
and `runScheduled(env, now, deps)` take injected dependencies for the tests that decide what an
app answers or what time it is. `test/support/policy.ts` builds submissions and walks a change
through approval and publication.

Tests of one file share storage, and nothing is rolled back between them. Do not rely on what
another test left behind: call `clearRecords()` or `wipeDatabase()` from `test/support/harness.ts`
in `beforeEach` or `beforeAll`. The test harness for queues does not report the delay a retry
asked for; `retryDelaySeconds` is tested on its own.

## Measurements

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
sign-in, the CI issuer and one app with its endpoints. Tests seed through the APIs
(`e2e/support/api.ts`). Every test fails on a request to another origin, a violation of the
content security policy or an error in the page. `SCREENSHOT_DIR=<dir>` saves a screenshot of each
main view. Chromium must be installed for the Playwright version in the catalog.

## Limits

The limits of the whole system are collected in [ARCHITECTURE.md](../../ARCHITECTURE.md#known-limitations).
These are core's.

- **Archived rows stay in D1** (see "Archive").
- **One purpose, one section.** A locale needs its own purposes' sections in that locale; the
  manifest cannot hold two language variants of one purpose's text.
- **A locale or region that is dropped keeps its last published version** as "in force".
- **Approved versions cannot be withdrawn.** A wrong approval is corrected by a new submission.
- **`effectiveAt` can lie before the approval.** A submission without `effectiveAt` takes the
  moment of submission, and the version is published when it is approved later. The effective
  date is part of the version's hashed content, so it then predates the publication.
- **Grants are stored as computed.** After `SKEW_WINDOW_SECONDS` is changed, grants computed
  before keep the old window until the subject's next event. The SDK computes its grants again
  when it learns of a new window; core does not.
- **Request events an app submits are not tracked as requests.** They are stored (with a
  deadline of at most a month), but only requests filed in the user API get a row core follows.
- **Enqueueing is not transactional with the database write.** If the queue refuses a message
  after the write, a webhook is missing; apps find the change at their next scheduled sync. A
  hand-over that was not enqueued leaves the request `pending`, visible in the admin API.
- **An objection cannot be taken back** in the user API. No joining of device events to
  persons, no rate limits.
- **Notifier, consent sync, detection, storage adapter and dashboard panel plugins are not
  called.** Only evidence exports are.
- **The dead-letter queue has no consumer and no view** in the admin API.
- **Core keeps no list of administrators.** Access or the identity provider decides who is one.
