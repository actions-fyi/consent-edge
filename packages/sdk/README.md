# @consentedge/sdk

The integration kit's runtime for TypeScript apps on Cloudflare Workers. It keeps the app's grant
state in the app's own D1 database, answers entitlement checks from it, and talks to core only in
the background. No request path of the app depends on core being reachable.

Everything the SDK says to core, and everything it accepts from core, is the protocol in
`@consentedge/schema`: routes, bodies, tokens, hashes and digests come from that package and are
not redeclared here.

```ts
import { createConsentedge } from "@consentedge/sdk";
import generated from "./consentedge.generated.ts"; // emitted by the CLI's build step

function consentedge(env: Env) {
  return createConsentedge({
    generated, // { manifest, sections }
    app: "example",
    coreUrl: env.CONSENTEDGE_CORE_URL,
    signingKey: env.CONSENTEDGE_SIGNING_KEY, // Ed25519 private JWK, as an object or JSON string
    db: env.DB,
    deletion: { "example/newsletter": ({ subject }) => deleteSubscriptions(env, subject) },
    retention: { "example/newsletter": ({ olderThan }) => deleteOlderThan(env, olderThan) },
    stores: { "d1:newsletter": { export: exportRows, erase: eraseRows } },
    deliverExport: (bundle) => putInR2AndSign(env, bundle),
  });
}

export default {
  async fetch(request, env, ctx) {
    const ce = consentedge(env);
    const url = new URL(request.url);
    if (url.pathname.startsWith("/consentedge/")) {
      return ce.handler({ basePath: "/consentedge" })(request, ctx);
    }
    const refusal = await ce.guard(subjectOf(request), { purpose: "example/newsletter" });
    if (refusal) return refusal;
    // …
  },
  scheduled(_controller, env, ctx) {
    ctx.waitUntil(consentedge(env).scheduled());
  },
} satisfies ExportedHandler<Env>;
```

`createConsentedge` does no I/O. It is cheap to call per request; an instance kept for the life of
the isolate additionally reuses what it read (see "Caching").

## What it does

| Area               | Methods                                                                                                    | Notes                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Recording          | `grant`, `withdraw`, `object`, `accept`, `noticeShown`, `events`                                           | One D1 batch: event, grant, outbox entry. Effective at once                                        |
| Entitlements       | `entitled`, `decide`, `decisions`, `featureEntitled`, `decideFeature`                                      | The schema package's pure `entitled`, fed from local tables                                        |
| Guards             | `guard` (plain: `Response` or `null`), `require` (throws), `check`, `middleware` (Hono)                    | By purpose, by feature, or by the manifest's `routes`                                              |
| Prompts            | `pendingPrompts`, `markAnnounced`                                                                          | Text from the compiled-in sections                                                                 |
| Background         | `scheduled` (all of it), or `sync`, `flushOutbox`, `processDeletions`, `processRequests`, `sweepRetention` | Never throws because of core                                                                       |
| Endpoints for core | `handler({ basePath })`                                                                                    | `POST /export`, `POST /erase`, `GET /requests/:id`, `POST /webhooks`, `GET /.well-known/jwks.json` |
| Identity           | `mintDashboardToken`, `dashboardUrl`, `jwks`                                                               | Token in the URL fragment                                                                          |
| Storage checks     | `store(id).write(…)`, `store(id).check(…)`, `filterInput`                                                  | Explicit: the caller names the data items                                                          |
| Inspection         | `status`, `migrate`                                                                                        |                                                                                                    |

## Source layout

| File                     | Concern                                                                                  |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| `consentedge.ts`         | `createConsentedge`: binds every function below to a context                             |
| `config.ts`              | Option and callback types                                                                |
| `context.ts`             | Checks options; holds the migration promise, the imported key and the per-instance cache |
| `db/migrations.ts`       | The SDK's schema, as an append-only list of migrations                                   |
| `db/tables.ts`           | Table names for a prefix                                                                 |
| `db/meta.ts`             | Key-value metadata                                                                       |
| `state/events.ts`        | `applyEvents`: the one place events are written; grant derivation                        |
| `state/party.ts`         | A subject's grants and document events, in the form `entitled` takes                     |
| `state/snapshot.ts`      | Published manifest, document revisions, reconciliation time (cached)                     |
| `state/digests.ts`       | Subject and bucket digests, root                                                         |
| `record.ts`              | Building and storing events recorded in the app                                          |
| `entitlements.ts`        | Decisions; the reconciliation limit                                                      |
| `guard.ts`               | Plain guard and Hono middleware                                                          |
| `prompts.ts`             | Pending prompts                                                                          |
| `core-client.ts`         | The only module that sends requests to core                                              |
| `outbox.ts`              | Delivery to `POST /v1/events`                                                            |
| `sync.ts`                | The hash sync procedure and the manifest refresh                                         |
| `deletions.ts`           | Deletion after withdrawal                                                                |
| `verify.ts`              | Verifying core's signed requests; core's key set; replay protection                      |
| `webhook.ts`             | `sync.poke`, `policy.published`, `request.created`                                       |
| `requests.ts`            | Export and erasure requests and their state                                              |
| `http.ts`                | The mountable handler                                                                    |
| `identity.ts`            | Identity tokens, dashboard URL, the app's key set                                        |
| `storage.ts`, `input.ts` | Checked D1 writes; request-body filter                                                   |
| `retention.ts`           | Retention sweep                                                                          |
| `maintenance.ts`         | The scheduled run                                                                        |
| `declared.ts`            | Pure lookups in a manifest (store items per purpose, purposes per route)                 |

Only `core-client.ts` calls `ctx.fetch`. Request-path code (`record.ts`, `entitlements.ts`,
`guard.ts`, `prompts.ts`, `storage.ts`, `input.ts`, `identity.ts`) must never import it, directly
or through `sync.ts`/`outbox.ts`. `test/offline.test.ts` counts core's requests to hold that line.
The one exception is `verify.ts`: verifying a request from core may fetch core's key set, and only
core's own requests get that far.

## Tables

The SDK creates its tables in the app's database at first use (or on `migrate()`), under
`tablePrefix` (default `consentedge_`). Migrations are safe to run from several isolates at once:
each runs in one batch with its version row, and a batch that fails because another isolate
applied the migration first is not an error. To change the schema, append to `MIGRATIONS`; never
edit a released entry.

| Table        | Content                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------ |
| `events`     | The app's copy of the events, as JSON, with the columns queries need                             |
| `grants`     | Deciding event per subject and purpose: `granted` (with its revision), `withdrawn` or `objected` |
| `digests`    | Digest per subject, with its bucket                                                              |
| `buckets`    | Digest per bucket; a missing row is the empty bucket                                             |
| `dirty`      | Subjects whose digest is out of date                                                             |
| `outbox`     | Events to send (`pending`), and events core refused (`rejected`, with core's reason)             |
| `meta`       | `installed_at`, `reconciled_at`, the published manifest, core's key set                          |
| `documents`  | Published policy version and document revision per document, locale and region                   |
| `deletions`  | Deletion orders after withdrawals, until the app's callback has succeeded                        |
| `requests`   | Export and erasure requests, their state, and the status last reported to core                   |
| `seen`       | Signature IDs and webhook IDs already handled                                                    |
| `announced`  | Optional purposes a subject has been told about                                                  |
| `migrations` | Applied schema versions                                                                          |

No table has a column for an IP address, a user agent or free text. Error objects passed to
`onError` are the app's to log; the SDK logs nothing.

## How the parts behave

**Published manifest.** Entitlements are decided against the manifest core reports as published
(`GET /v1/apps/{app}/manifests/current`, fetched by the sync and on `policy.published`), not the
one compiled into the app. A purpose the app was built with but that is not published yet is off.
Section text is looked up by hash in the compiled-in `sections`.

**Grants.** `grants` holds the deciding event by the rules of protocol §6 (`computeGrant`). The
comparison with the purpose's current revision happens when the grant is read, so a breaking
change needs no rewrite: old grants simply read as `outdated`.

**Recording.** `applyEvents` reads the pair's existing events, derives the grant, and writes the
event, the grant, a deletion order (if the purpose ended), the dirty mark and the outbox entry in
one `db.batch`, which D1 runs as a transaction.

**Sync.** A full run flushes the outbox, refreshes the manifest, the policy versions in force
(`GET /v1/apps/{app}/policy-versions`: what a missed `policy.published` would have announced;
`SyncResult.documentsChanged` counts them) and core's key set, compares roots,
then differing buckets, then exchanges events for each differing subject in both directions.
Events from core are accepted only if their ID is the hash of their content and their subject is
the one asked for. A run that had to leave subjects over (`maxSubjectsPerSync`) is not complete.
A poke exchanges the named subjects only.

**Reconciliation limit.** Only a complete full run sets `reconciled_at`. Once
`now − reconciled_at` exceeds `reconciliationLimitMs`, purposes whose instrument is `consent` are
decided `reconciliation_overdue`; all others continue.

**Deletion.** A withdrawal or objection that becomes the deciding event writes a deletion order in
the same batch. `processDeletions` calls the purpose's `deletion` callback with the store items
declared for that purpose alone (`exclusive`) and those it shares (`shared`); the order stays
pending, and is retried by every scheduled run, until the callback returns. If the subject has
granted again by then, the order is dropped.

**Requests.** `/export` and `/erase` record the request under core's ID and fulfil it at once (after
the response, when the handler is given the `ExecutionContext`). `request.created` only records
it; the scheduled run fulfils it if core does not call `/export` or `/erase`. A failing request is
retried up to `MAX_REQUEST_ATTEMPTS` times, then it is `failed`. A finished request is reported to
core at once (`POST /v1/requests/{id}/status`); if core cannot be reached, the scheduled run
sends the report later. Core also asks on its own, so the report only saves time.

**Route guard.** A route is checked against the purposes that declare it in the published
manifest or in the compiled-in one. Before the first sync, when nothing is known to be published,
a declared route is therefore refused (`purpose_unknown`), not waved through.

**Caching.** An instance reuses the manifest, document revisions and reconciliation time it read
for `cacheTtlMs` (30 s), and core's key set for its lifetime. Writes through the same instance
invalidate at once; other isolates catch up within the TTL.

## Choices the specification does not settle

Each can change while the protocol is at version 0.

1. **Nothing published, nothing on.** Until the first manifest has been fetched from core every
   purpose is `purpose_unknown`. `useCompiledManifestUntilSynced` is for local development.
2. **Reconciliation limit:** seven days by default; `null` disables it. Before the first complete
   sync it counts from the creation of the tables. A poke's partial sync does not count. The
   decision reason `reconciliation_overdue` is the SDK's own; it is not a protocol reason.
3. **Document revisions** reach the app through `policy.published` and, as the recovery for a
   missed webhook, through the list of versions in force that every full sync reads. The current
   revision of a document is the highest one announced for any locale and region.
4. **Instrument to document:** `contract` → `terms`, `processor_agreement` →
   `processing_agreement`, `confidentiality_terms` → `data_use` (`instrumentDocuments`).
5. **"Deployment has the purpose enabled"** is the `disabledPurposes` option; the protocol gives
   the app no way to learn it from core.
6. **Recording** is for person and organisation subjects of this app. A person is its own actor by
   default, with the authority the event type needs. An organisation's `granted`, `withdrawn`,
   `objected` and `accepted` need an explicit actor. Authority that does not cover the event type
   is refused locally rather than sent to core to be rejected.
7. **Events core rejects** stay in the app's table and stay effective locally; their outbox entry
   becomes `rejected` and they are not offered again. The subject's digests then differ for good,
   so every sync re-compares that subject. `status().outbox.rejected` shows the count.
8. **`request_completed` is recorded by core, not by the app.** The app reports the status of a
   finished request (`POST /v1/requests/{id}/status`) and answers `GET /requests/{id}`; core
   records the event.
9. **Erasure does not delete consent records.** The SDK's own events about the subject are
   evidence and would return with the next sync anyway. An export includes them.
10. **Deletion scope.** The callback is told which items are stored for the purpose alone; items
    that also name another purpose are listed separately and left to the app, whatever the state
    of the other purpose.
11. **Prompts.** `announcement` is a new kind beside the protocol's `consent`, `acceptance` and
    `notice`: an optional consent purpose the subject never answered and was not told about.
    Whether it was shown is local state (`markAnnounced`), not an event. A `notice` is due only
    for a document the subject has never been shown or accepted; the SDK cannot tell an editorial
    from an additive change of a document, since the webhook does not carry the tier.
12. **Storage check.** An item that names several purposes may be stored while at least one of
    them is entitled. A write that lists no items is refused.
13. **Input filter.** Declared inputs are the items with operation `collect` in purposes whose
    `routes` cover the path. Body fields map to data items by an explicit `fields` map, otherwise
    by identical name. Top level only.
14. **Route patterns:** `*` matches any run of characters; a trailing `/*` also matches the bare
    prefix.
15. **Webhook and signature replay.** A signature `jti` is accepted once (kept until it expires);
    a webhook `id` is ignored for seven days after it was handled.
16. **Core's key set** is fetched when none is cached, by every full sync, and at most once a
    minute per isolate when a signature fails with an unknown key.
17. **`/export` and `/erase` answer `202`** with `{ id }`; the ID is core's request ID.
18. **`status().manifestIsCompiled`** compares the published manifest with the compiled-in one by
    canonical form and without the `commit`, so a module checked into the repository (placeholder
    commit) matches the manifest CI pushed from the same declarations.
19. **`dashboardUrl`** defaults to `/user/` under `coreUrl`, where core serves the user dashboard.

## Known gaps

- No client for `GET /v1/entitlements`: the app decides locally and never needs it.
- Device subjects are not recorded (they belong to the gate).
- Bucket digests are recomputed by whichever run refreshes a dirty subject; two overlapping runs
  can leave a bucket digest one step behind until that bucket is touched again. The effect is one
  superfluous or one late exchange, never a wrong grant.
- The storage wrapper checks what the caller declares, not what the SQL does. The flow framework
  is the place for stronger guarantees.

## Tests

The SDK against the real core Worker is covered by the end-to-end suite in `examples/app/e2e`.

`pnpm --filter @consentedge/sdk test` runs in workerd through `@cloudflare/vitest-plugin` against
a real local D1 database (`wrangler.jsonc` exists only for this). Each test gets its own table
prefix. Core is played by `test/support/core-double.ts`, a fetch handler built from the schema
package that follows the protocol, can be made unreachable, and signs requests as core does. It is
the remote party, not a fake of a binding.
