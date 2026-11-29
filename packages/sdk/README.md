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

The protocol is in [PROTOCOL.md](../../PROTOCOL.md). [ARCHITECTURE.md](../../ARCHITECTURE.md) shows where
the SDK sits and explains labels such as "legal rule C9". The example app
([examples/app](../../examples/app)) is a complete integration.

## Commands

```sh
pnpm --filter @consentedge/sdk typecheck   # wrangler types, then tsgo
pnpm --filter @consentedge/sdk test        # in workerd, against real local D1
```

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
| Storage checks     | `store(id).write(…)`, `store(id).check(…)`, `filterInput`, `fieldNotices`                                  | Explicit: the caller names the data items                                                          |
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

| Table        | Content                                                                                                                                                          |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `events`     | The app's copy of the events, as JSON, with the columns queries need                                                                                             |
| `grants`     | Deciding event per subject and purpose: `granted` (with its revision), `withdrawn` or `objected`                                                                 |
| `digests`    | Digest per subject, with its bucket                                                                                                                              |
| `buckets`    | Digest per bucket; a missing row is the empty bucket                                                                                                             |
| `dirty`      | Subjects whose digest is out of date                                                                                                                             |
| `outbox`     | Events to send (`pending`, with `retry_at` once core refused them for a reason that may pass), and events core refused for good (`rejected`, with core's reason) |
| `versions`   | A counter per subject that makes two concurrent writers of one subject's grants collide                                                                          |
| `meta`       | `installed_at`, `reconciled_at`, the published manifest, the deployment's switches and skew window, the sync cursor, core's key set                              |
| `documents`  | Policy version in force per document, locale and region, with revision, tier and `noticeFrom`                                                                    |
| `policies`   | Effective date of every policy version the app learned of                                                                                                        |
| `deletions`  | Deletion orders after withdrawals, until the app's callback has succeeded                                                                                        |
| `requests`   | Export and erasure requests, their state, and the status last reported to core                                                                                   |
| `seen`       | Signature IDs and webhook IDs already handled                                                                                                                    |
| `announced`  | Optional purposes a subject has been told about                                                                                                                  |
| `migrations` | Applied schema versions                                                                                                                                          |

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
one `db.batch`, which D1 runs as a transaction. The read is not part of that transaction, so the
batch also inserts the next number of the subject's row in `versions`: of two writers that read
the same state only one can insert it, and the other reads again and computes the grant from the
full set (protocol §6: the same events give the same state in any arrival order).

**Who may record what.** `recordRefusal` of the schema package is applied before anything is
stored, and core applies the same function at intake: a consent for a person needs that person as
the actor (legal rule C9); `grant` and `withdraw` are for `consent` purposes and `object` for
`legitimate_interest` and `source_terms`; the privacy notice cannot be accepted (N2). `grant`
also refuses a purpose the deployment has switched off and a consent within the skew window after
a withdrawal, which would not count (`RecordRefusedError` with `code`, and `retryAt` for the
latter). A consent names the policy version of the privacy notice in force for the context's
locale and region unless the app passes another.

**What the app and core must agree on.** With the published manifest, core reports the purposes
the deployment has enabled and its skew window. The sync, `policy.published` and every poke store
them; entitlements, prompts and `grant` use them. If the skew window changes, the stored grants
are computed again. `disabledPurposes` switches off more, never on.

**Sync.** A full run flushes the outbox, refreshes the manifest, the policy versions in force
(`GET /v1/apps/{app}/policy-versions`: what a missed `policy.published` would have announced;
`SyncResult.documentsChanged` counts them) and core's key set, compares roots,
then differing buckets, then exchanges events for each differing subject in both directions.
Events from core are accepted only if their ID is the hash of their content and their subject is
the one asked for. A run that had to leave subjects over (`maxSubjectsPerSync`) is not complete, and the next run
goes on after the subject where it stopped.
A poke exchanges the named subjects only, and reads the manifest and the deployment's switches.

**Events core refuses.** For `in_the_future` and `unknown_purpose` (the app's clock was ahead;
core has not seen the manifest yet) the event stays `pending` and is offered again with a growing
delay (one minute, doubling, at most six hours). After the reconciliation limit, and for every
other reason at once, it is `rejected` for good: it stays in the app's records, leaves the synced
set (the digests no longer cover it), and a refused `granted` stops counting, with a deletion
order of reason `rejected` if the purpose thereby ends. A refused withdrawal or objection keeps
counting in the app: stopping is never undone by a refusal. Every refusal is reported through
`onError` as an `EventRefusedError` (event ID, type and reason; nothing about the subject). If
core turns out to hold a rejected event after all, the next exchange takes the mark off.

**Reconciliation limit.** Only a complete full run sets `reconciled_at`. Once
`now − reconciled_at` exceeds `reconciliationLimitMs`, purposes whose instrument is `consent` are
decided `reconciliation_overdue`; all others continue.

**Deletion.** A withdrawal or objection that becomes the deciding event writes a deletion order in
the same batch. `processDeletions` calls the purpose's `deletion` callback with the store items
declared for that purpose alone (`exclusive`) and those it shares (`shared`); the order stays
pending, and is retried by every scheduled run, until the callback returns. If the subject has
granted again by then, the order is dropped. A purpose that keeps items for itself alone and has
no callback keeps its order pending and is reported (`MissingCallbackError`) at every run; only
a purpose with nothing of its own is closed without a callback.

**Callbacks the declarations need.** The scheduled run compares the declarations with the
registered callbacks and reports what is missing through `onError`: purposes that store data
without a `retention` or without a retention callback, purposes that can end and keep items for
themselves alone without a deletion callback, and stores keyed by a subject without `erase`.

**Requests.** `/export` and `/erase` record the request under core's ID and fulfil it at once (after
the response, when the handler is given the `ExecutionContext`). `request.created` only records
it; the scheduled run fulfils it if core does not call `/export` or `/erase`. A failing request is
retried up to `MAX_REQUEST_ATTEMPTS` times, then it is `failed`. An erasure checks first that every
store it has to reach has an `erase` callback: all declared stores with a `subjectKey`, derived
ones included (legal rule R4), or for one purpose the stores that keep items for it alone. If
one is missing nothing is erased and the request fails; it never completes with a store left
untouched. A finished request is reported to
core at once (`POST /v1/requests/{id}/status`); if core cannot be reached, the scheduled run
sends the report later. Core also asks on its own, so the report only saves time.

**Route guard.** A route is checked against the purposes that declare it in the published
manifest or in the compiled-in one. Before the first sync, when nothing is known to be published,
a declared route is therefore refused (`purpose_unknown`), not waved through.

**Caching.** An instance reuses the manifest, document revisions and reconciliation time it read
for `cacheTtlMs` (30 s), and core's key set for its lifetime. Writes through the same instance
invalidate at once; other isolates catch up within the TTL.

## Choices

What the protocol leaves to the SDK. Each can change while the protocol is at version 0.

1. **Nothing published, nothing on.** Until the first manifest has been fetched from core every
   purpose is `purpose_unknown`. `useCompiledManifestUntilSynced` is for local development.
2. **Reconciliation limit:** seven days by default; `null` disables it. Before the first complete
   sync it counts from the creation of the tables. A poke's partial sync does not count. The
   decision reason `reconciliation_overdue` is the SDK's own; it is not a protocol reason.
3. **Document revisions** reach the app through `policy.published` and, as the recovery for a
   missed webhook, through the list of versions in force that every full sync reads. The current
   revision of a document is the highest one announced for any locale and region. Both carry the
   tier and `noticeFrom`, from which the notice prompts follow.
4. **Instrument to document:** `contract` → `terms`, `processor_agreement` →
   `processing_agreement`, `confidentiality_terms` → `data_use` (`instrumentDocuments`).
5. **"Deployment has the purpose enabled"** is read from core with the published manifest.
   Until core has said, a published manifest's required purposes are on and its optional ones
   off, as core starts them; with the compiled-in manifest as a stand-in everything is on.
   `disabledPurposes` is an additional local switch.
6. **Recording** is for person and organisation subjects of this app. A person is its own actor by
   default, with the authority the event type needs. An organisation's `granted`, `withdrawn`,
   `objected` and `accepted` need an explicit actor. Authority that does not cover the event type
   is refused locally rather than sent to core to be rejected.
7. **Events core rejects** are retried or leave the synced set, and a rejected consent does not
   count (see "Events core refuses"). `status().outbox` shows `pending`, `retrying` and
   `rejected`. Deleting what was stored on a consent core never accepted is the stricter reading
   of C6; the deletion callback is told the reason `rejected`.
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
    Whether it was shown is local state (`markAnnounced`), not an event. A `notice` is due for a
    notice document the subject was never shown (`cause: "first"`), and for any document the
    subject was shown or accepted that changed since by an additive or breaking change
    (`cause: "changed"`, with the `tier`): the subject must have seen a version that took effect
    at or after the document's `noticeFrom`, as in core's own evaluation. Editorial changes pass
    silently. A document that needs a new acceptance gets the acceptance prompt only.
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
20. **Core's answers carry the protocol header.** An answer without a supported
    `Consentedge-Protocol` value is not taken for core's (`CoreResponseError`,
    `unsupported_protocol_version`). The key set at `/.well-known/jwks.json` is exempt.
21. **`fieldNotices(route, fields)`** returns, per form field, the purposes that collect its data
    item on the route with instrument, retention, recipients and section text (legal rule N3).
    Rendering is the app's.
22. **`instrumentDocuments` must not name a notice document**, and `accept` refuses one.

## Known gaps

- No client for `GET /v1/entitlements`: the app decides locally and never needs it.
- Device subjects are not recorded (they belong to the gate).
- An export does not check that every store has an `export` callback; only erasure is strict.
- The owner of a purpose is not checked when recording: a person can consent to a purpose whose
  data belongs to an organisation, which core's user dashboard refuses. The entitlement function
  asks for both parties' consent there; which of the two is meant is open.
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
