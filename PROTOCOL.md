# The consentedge protocol, version 0

This is the protocol as `@consentedge/schema` implements it and as core, the SDK and the CLI speak
it. It is written so that an independent implementation can interoperate. Where this text and the
schema package differ, the schema package (`packages/schema/src`) is right and this text has a
bug.

Version 0 is unstable: anything here may change without notice. Changes that alter IDs or digests
are marked **hash**.

Comments in the code cite this document as "protocol §N", and the glossary at its end as
"glossary".

| §   | Topic                                                | Source in `packages/schema/src`                        |
| --- | ---------------------------------------------------- | ------------------------------------------------------ |
| 1   | [Conventions](#1-conventions)                        | `version.ts`, `canonical.ts`, `hash.ts`, `time.ts`     |
| 2   | [Identifiers](#2-identifiers)                        | `identifiers.ts`, `locale.ts`                          |
| 3   | [Manifest](#3-manifest)                              | `manifest.ts`, `manifest-validate.ts`, `section.ts`    |
| 4   | [Tiers](#4-tiers)                                    | `tiers.ts`, `duration.ts`                              |
| 5   | [Policy versions](#5-policy-versions)                | `policy-version.ts`                                    |
| 6   | [Events and state](#6-events-and-state)              | `events.ts`, `grant.ts`, `record-rules.ts`             |
| 7   | [Synchronisation](#7-synchronisation)                | `sync.ts`, `api/events.ts`, `api/sync.ts`              |
| 8   | [Entitlements](#8-entitlements)                      | `entitlements.ts`, `api/entitlements.ts`               |
| 9   | [Authentication](#9-authentication)                  | `tokens.ts`, `request-signing.ts`, `jws.ts`, `jwks.ts` |
| 10  | [Endpoints and webhooks](#10-endpoints-and-webhooks) | `routes.ts`, `api/*.ts`                                |
| 11  | [Versioning](#11-versioning)                         | `version.ts`                                           |
|     | [Glossary](#glossary), [Test vectors](#test-vectors) |                                                        |

The parties: **core** (one Worker per deployment, holds the records), **apps** (each with its own
copy of its subjects' events), **CI** (submits an app's manifest) and the **gate** (edge
middleware; named by the protocol, not built).

## 1. Conventions

**Transport.** HTTPS, JSON bodies in UTF-8.

**Version header.** Every request and response carries `Consentedge-Protocol: 0`. Core requires
it on requests under `/v1/`; elsewhere (key set, dashboards) it may be absent, but any value
other than `0` is refused with `unsupported_protocol_version`. The SDK does not accept an answer
from core without the header, except the key set.

**Errors** are `application/problem+json` (RFC 9457). `type` is
`urn:consentedge:problem:<code>`:

| Code                           | Status | Meaning                              |
| ------------------------------ | ------ | ------------------------------------ |
| `invalid_request`              | 400    | Malformed request                    |
| `unsupported_protocol_version` | 400    | Version header missing or not `0`    |
| `unauthorized`                 | 401    | No acceptable token                  |
| `forbidden`                    | 403    | Authenticated, not permitted         |
| `not_found`                    | 404    |                                      |
| `conflict`                     | 409    |                                      |
| `invalid_transition`           | 409    | Lifecycle move not allowed (§5)      |
| `invalid_event`                | 422    | A malformed event in a batch (§7)    |
| `invalid_manifest`             | 422    | Manifest or submission refused (§10) |
| `tier_too_low`                 | 422    | Declared tier below the minimum (§4) |
| `rate_limited`                 | 429    |                                      |
| `internal`                     | 500    |                                      |

Problems may carry extension members. Core uses `code` (a finer reason), `issues`
(`[{ path, message }]` for validation errors) and others named with each endpoint. An error
names where a value was wrong and what was expected, never the value received.

**Timestamps** are RFC 3339 in UTC with exactly three fractional digits and the suffix `Z`:
`2026-11-28T17:00:00.000Z`. Other forms of the same instant are rejected, so string order equals
time order. **hash**

**Hashes** are SHA-256, written `sha256:` followed by 64 lowercase hex digits (71 ASCII
characters). Strings are hashed as UTF-8.

**Canonical form.** Objects are hashed in their RFC 8785 (JCS) form. Input is limited to plain
objects, arrays, strings, finite numbers, booleans and `null`; a member whose value is
`undefined` is left out; lone surrogates are an error.

**Strictness.** Manifests, policy versions and events reject unknown members, so the hashed
content is exactly what the schema knows. A new optional member needs a release of the schema
package first (§11).

**Signatures** are JWS compact serialisations with `alg: EdDSA` (Ed25519). Each party publishes
its public keys as a JWKS at `/.well-known/jwks.json` (core at its origin, an app under the URL
it registers). `kid` defaults to the RFC 7638 thumbprint. RS256 is accepted only for tokens of
external issuers (GitHub Actions, the admin sign-in). A key set is read up to 64 KiB and 32 keys
and reduced to its public members.

## 2. Identifiers

| Thing    | Form                                  | Rule                                                                                              |
| -------- | ------------------------------------- | ------------------------------------------------------------------------------------------------- |
| App slug | `example`                             | 1 to 64 of `a-z 0-9 -`, not starting or ending with `-`. `cat` is reserved                        |
| Subject  | `device:<id>`                         | `<id>`: 1 to 128 of `A-Z a-z 0-9 . _ ~ -`                                                         |
|          | `person:<app>/<id>`, `org:<app>/<id>` | The kind of an `org:` subject is called `organisation`                                            |
| Purpose  | `<app>/<name>`                        | `<name>` follows the app slug rule                                                                |
|          | `cat/<vendor>/<name>`                 | A catalogue purpose; vendor and name follow the app slug rule                                     |
| Document | `privacy_notice`                      | `[a-z][a-z0-9_]{0,63}`. Well known: `privacy_notice`, `terms`, `processing_agreement`, `data_use` |
| Locale   | `de`, `en-GB`                         | `[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}`                                                              |
| Region   | `EU`, `DE`, `US-CA`                   | `[A-Z]{2}(-[A-Z0-9]{1,3})?`                                                                       |
| Request  | `req_8f3a`                            | 1 to 64 of `A-Z a-z 0-9 _ -`                                                                      |

The subject character set excludes `@`, so an email address is not a valid ID. Apps with other
ID characters encode them. Device subjects carry no app; core keeps them per calling app.

In URL paths identifiers are percent-encoded (`person%3Aexample%2F8841`).

## 3. Manifest

A manifest is an app's declarations at one commit. Its hash is the hash of its canonical form.

```json
{
  "v": 0,
  "app": "example",
  "commit": "4f1c2ab",
  "purposes": [
    {
      "id": "example/ai-summaries",
      "class": "confidential",
      "owner": "organisation",
      "instrument": "confidentiality_terms",
      "optional": true,
      "revision": 2,
      "data": { "repo.commit_titles": ["use", "share"], "repo.summary": ["store"] },
      "recipients": ["anthropic"],
      "retention": "P90D",
      "routes": ["/api/summaries/*"],
      "cookies": [],
      "section": { "path": "sections/ai-summaries.md", "hash": "sha256:…" }
    }
  ],
  "stores": [
    {
      "id": "d1:summaries",
      "subjectKey": "installation_id",
      "items": { "repo.summary": ["example/ai-summaries"] },
      "derivedFrom": ["github:commits"]
    }
  ],
  "lowering": [{ "processor": "stats.count-users", "to": "aggregate", "reason": "Count only" }],
  "features": [{ "id": "summaries", "purposes": ["example/ai-summaries"] }]
}
```

| Member                  | Required | Type and rule                                                                                                                    |
| ----------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `v`                     | yes      | `0`                                                                                                                              |
| `app`                   | yes      | App slug                                                                                                                         |
| `commit`                | yes      | 7 to 64 lowercase hex digits                                                                                                     |
| `purposes`              | yes      | Array, may be empty                                                                                                              |
| `purposes[].id`         | yes      | Purpose ID                                                                                                                       |
| `purposes[].class`      | yes      | `personal`, `confidential`, `public`                                                                                             |
| `purposes[].owner`      | yes      | `person`, `organisation`, `public`                                                                                               |
| `purposes[].instrument` | yes      | `consent`, `contract`, `legitimate_interest`, `legal_obligation`, `processor_agreement`, `confidentiality_terms`, `source_terms` |
| `purposes[].optional`   | yes      | Boolean                                                                                                                          |
| `purposes[].revision`   | yes      | Integer ≥ 1                                                                                                                      |
| `purposes[].data`       | yes      | Data item → non-empty list of distinct operations (`collect`, `store`, `use`, `share`)                                           |
| `purposes[].recipients` | yes      | Distinct names, may be empty                                                                                                     |
| `purposes[].retention`  | no       | ISO 8601 duration with integer components (`P90D`, `P1Y6M`, `PT12H`)                                                             |
| `purposes[].routes`     | no       | Paths starting with `/`, at most 256 characters                                                                                  |
| `purposes[].cookies`    | no       | Cookie names                                                                                                                     |
| `purposes[].section`    | no       | `{ path, hash, regions?, locale? }`                                                                                              |
| `stores`                | yes      | Array, may be empty                                                                                                              |
| `stores[].id`           | yes      | `<kind>:<name>`, e.g. `d1:summaries`                                                                                             |
| `stores[].subjectKey`   | no       | Name of the column or key that holds the subject                                                                                 |
| `stores[].items`        | yes      | Data item → non-empty list of distinct purpose IDs                                                                               |
| `stores[].derivedFrom`  | no       | Non-empty list of distinct store IDs                                                                                             |
| `lowering`              | yes      | Array of `{ processor, to, reason }`, may be empty. `reason` is 1 to 500 characters                                              |
| `features`              | no       | Array of `{ id, purposes }`; `purposes` is non-empty and distinct                                                                |

Formats: a data item is dot-separated lowercase segments (`contact.email`). Recipient,
processor, feature and lowering target names are lowercase with `. _ -`. `lowering[].to` is an
uninterpreted name. All names are at most 128 characters. **hash**

**Sections.** A section is the legal text of one purpose. Its hash is the SHA-256 of the text
after normalisation, in this order: Unicode NFC; `CR LF` and lone `CR` become `LF`; spaces and
tabs before each `LF` and at the end are removed; all `LF` at the end are removed. Other Unicode
spaces are kept. **hash** A section may carry `regions` and `locale`; without them it matches
all. A purpose has one section, so the manifest cannot hold two language variants of one
purpose's text.

**Rules** (`validateManifest`). Errors make the manifest invalid; warnings do not.

| Code                                                                              | Severity | Rule                                                                                              |
| --------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------- |
| `schema`                                                                          | error    | The shape above                                                                                   |
| `duplicate_purpose`, `duplicate_store`, `duplicate_lowering`, `duplicate_feature` | error    | An ID appears twice                                                                               |
| `foreign_purpose`                                                                 | error    | A purpose is neither `<app>/…` of the manifest's app nor `cat/…`                                  |
| `unknown_purpose`                                                                 | error    | A store item or a feature names an undeclared purpose                                             |
| `consent_without_section`                                                         | error    | A `consent` purpose of the app names no section. Catalogue purposes are exempt                    |
| `derived_from_self`, `derivation_cycle`                                           | error    | A store derives from itself, directly or through others                                           |
| `purpose_not_permitted_for_source`                                                | error    | A derived store's purposes must each be permitted for every source (below)                        |
| `undeclared_source`                                                               | warning  | A `derivedFrom` entry is not a declared store; the rule above is not checked for it               |
| `item_not_stored_by_purpose`                                                      | warning  | A store item names a purpose whose `data` does not list that item with `store`                    |
| `stored_without_retention`                                                        | warning  | A purpose stores data (a `store` operation, or a store item names it) and declares no `retention` |

A store is derived when it has `derivedFrom`. Its purposes are all purposes its items name. A
purpose is permitted for a source when the source is a store declared in the same manifest and
at least one of that store's items names the purpose.

## 4. Tiers

A change between two manifests has a minimum tier: `editorial` < `additive` < `breaking`. The
author declares a tier; a check fails if the declared tier is below the minimum
(`computeMinimumTier(previous, next, { history })`). `previous` is `null` when nothing was
published; every purpose is then new.

| Change to a purpose                                                                                      | Minimum tier                              | Reason code                      |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------- |
| Section text changed (the hash differs)                                                                  | editorial                                 | `section_text_changed`           |
| Narrowed: recipient, data item, operation or cookie removed; retention shortened; required made optional | editorial                                 | `declaration_narrowed`           |
| Routes, section path, locale or regions changed; retention rewritten to the same length                  | editorial                                 | `declaration_detail_changed`     |
| Purpose removed                                                                                          | editorial                                 | `purpose_removed`                |
| Recipient added                                                                                          | additive; breaking on a `consent` purpose | `recipient_added`                |
| Data item added                                                                                          | additive; breaking on a `consent` purpose | `data_item_added`                |
| Operation added to an item                                                                               | additive; breaking on a `consent` purpose | `operation_added`                |
| Cookie added                                                                                             | additive; breaking on a `consent` purpose | `cookie_added`                   |
| A store newly keeps an item for the purpose, and the purpose did not declare storing it                  | additive; breaking on a `consent` purpose | `stored_item_added`              |
| Purpose added (never published before)                                                                   | additive                                  | `purpose_added`                  |
| Instrument changed                                                                                       | breaking                                  | `instrument_changed`             |
| `class` or `owner` changed                                                                               | breaking                                  | `class_changed`, `owner_changed` |
| Optional made required                                                                                   | breaking                                  | `optional_made_required`         |
| Retention lengthened                                                                                     | breaking                                  | `retention_lengthened`           |
| Revision raised                                                                                          | breaking                                  | `revision_raised`                |
| Purpose declared again after it was removed                                                              | breaking                                  | `purpose_readded`                |

Features: a new feature (`feature_added`) or a feature that needs a further purpose
(`feature_extended`) is additive; a removed one (`feature_removed`) is editorial. Store changes
other than `stored_item_added` do not move the tier. No change gives `editorial` with no
reasons.

Details:

- "On a `consent` purpose" is decided by the instrument in the **new** manifest.
- Retention is compared in seconds; a year is 365 days, a month 30 days. No `retention` means no
  limit: removing it is lengthening, adding it is narrowing.
- `history` maps each purpose to the highest revision it ever had in a published manifest,
  including purposes no manifest declares any more. A purpose that is not in `previous` but in
  `history` is `purpose_readded`.
- A lowering processor that is new, or whose `to` changed, is listed for review
  (`review.loweringProcessors`). It does not move the tier.

**Revision rules.** Violations are errors and fail the check whatever the declared tier:

| Code                                      | Rule                                                                       |
| ----------------------------------------- | -------------------------------------------------------------------------- |
| `breaking_without_revision`               | A breaking change to a purpose must raise its revision                     |
| `revision_raised_without_breaking_change` | A revision is raised only by a breaking change                             |
| `revision_decreased`                      | A revision never decreases                                                 |
| `revision_not_above_history`              | A purpose declared again must start above the highest revision it ever had |
| `app_mismatch`                            | The two manifests belong to different apps                                 |

A revision may rise by more than one. A new purpose may start at any revision.

**Effects.** An editorial change prompts nobody. An additive or breaking change to a document
causes a notice prompt until the subject has seen a version from then on (`noticeFrom`, §10). A
breaking change to a purpose raises its revision, so grants for the old revision read `outdated`
(§6) as soon as the manifest is in force. A breaking version of a document raises the document's
revision, so acceptances must be repeated (§8).

## 5. Policy versions

A policy version is an immutable snapshot of one document for one locale and region. Its ID is
the hash of its canonical form.

```json
{
  "v": 0,
  "document": "privacy_notice",
  "locale": "de",
  "region": "EU",
  "sections": ["sha256:…", "sha256:…"],
  "manifest": "sha256:…",
  "catalogue": "9c2e1d0",
  "effectiveAt": "2026-12-01T00:00:00.000Z"
}
```

`sections` is non-empty and lists section hashes in document order. `catalogue` (a commit, 7 to
64 hex digits) is optional. `effectiveAt` is part of the hashed content.

**Lifecycle.** `pending → approved → published`, or `pending → rejected`. An approved version
cannot be rejected; `published` and `rejected` are final. An approved version is due for
publication when `effectiveAt` is not after now.

**Document revision.** Each document of an app has a revision counter, kept by core beside the
policy version and outside its hashed content. It starts at 1 and rises by one when a version of
tier `breaking` for that document is published. `accepted` events name it, and entitlements
compare against it (§8).

**What core adds** (not part of the hashed object, but visible in the API):

- The versions one submission creates are a batch. A batch is published as a whole, in one
  transaction, once all its versions are approved and `effectiveAt` has come. Rejecting one
  version rejects the pending rest of its batch.
- All versions of one document in a batch share one tier and one revision.
- A new submission rejects the app's other pending versions as superseded.

## 6. Events and state

An event is an immutable record. Its `id` is the hash of its canonical form without the `id`
member. **hash**

```json
{
  "v": 0,
  "type": "granted",
  "subject": "person:example/8841",
  "actor": "person:example/8841",
  "authority": ["consent.manage"],
  "purpose": "example/newsletter",
  "revision": 1,
  "section": "sha256:…",
  "policy": "sha256:…",
  "occurredAt": "2026-11-28T17:00:00.000Z",
  "origin": "app",
  "context": { "locale": "de", "region": "DE" }
}
```

Members of every event:

| Member       | Required | Rule                                                               |
| ------------ | -------- | ------------------------------------------------------------------ |
| `v`          | yes      | `0`                                                                |
| `type`       | yes      | See below                                                          |
| `subject`    | yes      | Subject ID                                                         |
| `actor`      | no       | A person subject. Never present for a device subject               |
| `authority`  | no       | Non-empty list of distinct scopes. Present exactly when `actor` is |
| `occurredAt` | yes      | Timestamp                                                          |
| `origin`     | yes      | `app`, `core` or `gate`                                            |
| `context`    | no       | `{ locale?, region? }` and nothing else                            |

Members per type. No other member is allowed, so an event cannot carry an IP address, a user
agent or free text.

| Type                   | Further members                                     | Authority the actor needs |
| ---------------------- | --------------------------------------------------- | ------------------------- |
| `granted`, `withdrawn` | `purpose`, `revision`; optional `section`, `policy` | `consent.manage`          |
| `objected`             | `purpose`, `revision`; optional `section`, `policy` | `privacy.manage`          |
| `accepted`             | `document`, `policy`, `revision` (the document's)   | `terms.accept`            |
| `notice_shown`         | `document`, `policy`                                | none                      |
| `request_export`       | `request`, `deadline`                               | `data.request`            |
| `request_erasure`      | `request`, `deadline`; optional `purpose`           | `data.request`            |
| `request_completed`    | `request`                                           | none                      |

Document-level events have no `purpose` member at all. Events without an actor are allowed for
any subject (core records `request_completed` that way); they need no authority.

**Who may record what** (`recordRefusal`; applied by the SDK, by core's intake and by core's
user API):

- `granted` for a person subject needs that person as the actor (`not_the_data_subject`).
- `granted` and `withdrawn` are for `consent` purposes; `objected` is for `legitimate_interest`
  and `source_terms` purposes (`wrong_instrument`).
- `accepted` never names `privacy_notice` (`not_acceptable`).

The owner of a purpose (`person`, `organisation`) is not part of these rules.

### State

The grant of one subject for one purpose is a function of the set of events
(`computeGrant(events, { currentRevision, skewWindowMs })`). Two parties with the same events
and the same inputs compute the same state, in any arrival order.

1. Take the `granted`, `withdrawn` and `objected` events of the pair. An ID counts once.
2. Order by `occurredAt`, then by `id` (string comparison).
3. A `granted` event is set aside if a `withdrawn` or `objected` event precedes it in that order
   by at most the skew window (inclusive). The last event not set aside decides.
4. If the deciding event is `granted` for a revision other than the current one, the state is
   `outdated`. Withdrawals and objections hold whatever their revision.

States: `granted`, `outdated`, `withdrawn`, `objected`, `none`. The skew window defaults to 5
minutes and is a setting of the deployment; an app reads it from core (§10,
`manifests/current`). So a withdrawal followed by a grant two minutes later stays withdrawn, and
a further grant ten minutes later is granted again. At the same instant the withdrawal wins.

**Acceptance** (`computeAcceptance`) cannot be taken back: a document is `accepted` when any
`accepted` event of the subject names the document's current revision, `outdated` when only
other revisions are named, `none` otherwise.

## 7. Synchronisation

Core and each app hold the events of the app's subjects. Both sides offer events to each other
until they hold the same set. Because state is a function of the set (§6), equal sets mean equal
state.

**Sending.** `POST /v1/events` (§10) is idempotent by event ID.

**Digests.** Each side keeps a three-level digest tree over its events of one app:

| Level          | Input to SHA-256                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Subject digest | The subject's event IDs in written form (`sha256:<hex>`), deduplicated, sorted ascending by code unit, concatenated without separator                  |
| Bucket number  | The first byte (0 to 255) of the SHA-256 of the subject ID                                                                                             |
| Bucket digest  | For each `(subject, digest)` pair of the bucket, sorted ascending by subject: `<subject> LF <digest> LF`, concatenated. Empty bucket: the empty string |
| Root           | The 256 bucket digests in written form, in bucket order 0 to 255, concatenated without separator                                                       |

A subject without events is in no bucket. Events core refused for good are not part of the
sender's digests.

**Procedure**, run by the app:

1. Compare roots (`GET /v1/sync/root`). Equal: done.
2. Compare the 256 bucket digests from the same answer.
3. For each differing bucket, compare subject digests (`GET /v1/sync/buckets/{n}`).
4. For each differing subject, read core's events (`GET /v1/subjects/{subject}/events`), store
   the ones missing locally and send the ones core lacks (`POST /v1/events`).

An event from core is accepted only if its ID is the hash of its content and its subject is the
one asked for. The `sync.poke` webhook (§10) shortens the wait: it names subjects to exchange at
once.

## 8. Entitlements

`entitled(input)` decides whether a purpose may run for a subject now. It takes resolved state,
not events: the purpose as the published manifest declares it, whether the deployment has it
enabled, the grant and the accepted document revision of each party, and the document's current
revision. In order:

1. The purpose must be in the published manifest (`purpose_unknown`).
2. The deployment must have it enabled (`purpose_disabled`).
3. The instrument's condition must hold:

| Instrument                                     | Condition                                                      | Reasons when it fails                                                                    |
| ---------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `consent`                                      | The grant is `granted` at the purpose's current revision       | `consent_missing`, `consent_outdated`, `consent_withdrawn`                               |
| `contract`                                     | The terms were accepted at the document's current revision     | `terms_not_accepted`, `terms_outdated`                                                   |
| `legitimate_interest`, `source_terms`          | The state is not `objected`                                    | `objected`                                                                               |
| `processor_agreement`, `confidentiality_terms` | The organisation accepted the document at its current revision | `organisation_required`, `organisation_not_accepted`, `organisation_acceptance_outdated` |
| `legal_obligation`                             | Always                                                         |                                                                                          |

`consent_withdrawn` also covers an `objected` state on a consent purpose. The reason for success
is `ok`.

**A person within an organisation.** When the query names an organisation, the instrument's
condition is evaluated for the organisation first and then for the person, and both must hold.
For `processor_agreement` and `confidentiality_terms` the condition is about the organisation
only: the subject itself if it is one, otherwise the organisation named. A failed decision names
the `party` whose condition failed: `subject` or `organisation`.

**Instrument to document.** `contract` rests on `terms`, `processor_agreement` on
`processing_agreement`, `confidentiality_terms` on `data_use`. Core fixes this mapping; the SDK
has the same default.

**Enabled purposes.** When a manifest is published, purposes the deployment has no setting for
get one: required purposes on, optional ones off. An app reads the enabled set from core (§10).

**Prompts** are what a subject has yet to be asked or shown:

| Kind         | Members                                             | When core lists it                                                                                                                          |
| ------------ | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `consent`    | `purpose`, `revision`, optional `section`, `policy` | An enabled consent purpose is `consent_missing` or `consent_outdated`. A withdrawal does not prompt                                         |
| `acceptance` | `document`, `revision`, `policy`                    | A purpose lacks the acceptance of a document that has a published version. Once per document                                                |
| `notice`     | `document`, `policy`                                | The subject has seen no version of the document that took effect at or after its `noticeFrom`, and no acceptance prompt covers the document |

The SDK computes prompts locally by the same rules and adds one kind of its own,
`announcement`, which is not part of the protocol.

**Entitlement token.** The decisions in signed form, for the gate: a JWT signed by core (§9)
that lists the entitled purposes. It travels to an origin in the `Consentedge-Entitlements`
header.

## 9. Authentication

Authentication is asymmetric throughout. There are no shared secrets.

| Caller → callee      | Credential                                                           | Verified against                            |
| -------------------- | -------------------------------------------------------------------- | ------------------------------------------- |
| App server → core    | App token: `Authorization: Bearer <JWT>`                             | The app's JWKS                              |
| CI → core            | GitHub Actions OIDC token as bearer token (RS256)                    | The issuer's JWKS and the app's trust rules |
| Core → app           | Request signature in `Consentedge-Signature`                         | Core's JWKS                                 |
| User → core          | Identity token minted by the app, as bearer token                    | The app's JWKS                              |
| Administrator → core | Cloudflare Access JWT or OIDC ID token (RS256). Outside the protocol | The configured issuer's JWKS                |

Every kind of token has its own `typ` header and is rejected as any other kind.

| Token             | `typ`                          | Claims                                                                                                                                   |
| ----------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| App token         | `consentedge-app+jwt`          | `iss` (app slug), `aud` (core's origin), `exp`; optional `iat`, `jti`                                                                    |
| Identity token    | `consentedge-identity+jwt`     | `iss` (app slug), `sub` (the acting person), `sbj` (the subject), `auth` (authority scopes), `exp`, `jti`; optional `org`, `aud`, `iat`  |
| Entitlement token | `consentedge-entitlements+jwt` | `iss` (core's origin), `sub` (the subject), `ent` (entitled purposes), `iat`, `exp`; optional `aud` (app slug), `org`, `manifest`, `jti` |
| Request signature | `consentedge-request+jwt`      | `iss` (core's origin), `htm`, `htu`, `bh`, `iat`, `exp`, `jti`; optional `aud` (app slug)                                                |

Rules:

- **Lifetime.** App and identity tokens are valid for at most 5 minutes: `exp ≤ now + 300 s`,
  with a clock tolerance of 30 seconds. `iat` is not required. An expired token is refused
  (`expired`), a longer one too (`lifetime_too_long`).
- **Audience.** Core requires `aud` of app tokens and identity tokens to be its own origin. The
  identity token's schema leaves `aud` optional; core refuses a token without it.
- **Identity token.** `sub`, `sbj` and `org` must belong to the issuing app. Core accepts a
  token once (by `jti`). Authority is the app's assertion: core checks the scopes in the token,
  not memberships. Scopes: `terms.accept`, `consent.manage`, `privacy.manage`, `data.request`.
- **Request signature.** A JWT that binds one request: `htm` is the method in upper case, `htu`
  the full URL including the query, `bh` the hash of the body bytes (of the empty string for no
  body). Lifetime 60 seconds by default; a verifier accepts at most 300. The receiver rejects a
  `jti` it has seen.
- **CI token.** Claims `iss`, `aud`, `repository`, `ref`, `exp`; optional `environment`,
  `repository_id`, `repository_owner_id`. A trust rule is
  `{ repository, ref, environment?, repositoryId?, ownerId? }`. A token matches a rule in full
  when `repository` matches without regard to case, `ref` is equal, `environment` is equal if
  the rule names one, and the two IDs are equal if the rule pins them. It matches the rule's
  repository when the name and the pinned IDs match. Core asks for a full match to submit a
  manifest, and for a repository match to read (§10).
- **Key sets** are fetched over `https:` (`http:` for the local machine), without following
  redirects.

Verification failures have a code: `malformed`, `unsupported_algorithm`, `unknown_key`,
`bad_signature`, `wrong_type`, `expired`, `not_yet_valid`, `lifetime_too_long`, `wrong_issuer`,
`wrong_audience`, `invalid_claims`, `request_mismatch`, `jwks_unavailable`. Core passes it on as
the problem's `code`.

## 10. Endpoints and webhooks

Route parameters are written `{name}` here and `:name` in `ROUTES`. Shapes are named after
their schema in `packages/schema/src/api/`; a schema `XSchema` parses to the type `X`.

### Endpoints of core

| Method and path                         | Caller                           | Request                 | Response                          |
| --------------------------------------- | -------------------------------- | ----------------------- | --------------------------------- |
| `POST /v1/events`                       | app                              | `EventsBatchRequest`    | `EventsBatchResponse`             |
| `GET /v1/sync/root`                     | app                              |                         | `SyncRootResponse`                |
| `GET /v1/sync/buckets/{n}`              | app                              |                         | `SyncBucketResponse`              |
| `GET /v1/subjects/{subject}/events`     | app                              |                         | `SubjectEventsResponse`           |
| `GET /v1/entitlements`                  | app                              | query `subject`, `org?` | `EntitlementsResponse`            |
| `GET /v1/entitlements/token`            | app                              | query `subject`, `org?` | `EntitlementTokenResponse`        |
| `POST /v1/apps/{app}/manifests`         | CI, full match                   | `ManifestSubmitRequest` | `ManifestSubmitResponse`          |
| `GET /v1/apps/{app}/manifests/current`  | CI, repository match; or the app |                         | `ManifestCurrentResponse`         |
| `GET /v1/apps/{app}/manifests/base`     | CI, repository match; or the app |                         | `ManifestBaseResponse`            |
| `GET /v1/apps/{app}/policy-versions`    | CI, repository match; or the app |                         | `PublishedPolicyVersionsResponse` |
| `POST /v1/policy-versions/{id}/approve` | the privacy contact              | `{}`                    | `PolicyVersionApproveResponse`    |
| `POST /v1/requests/{id}/status`         | app                              | `RequestStatusReport`   | `RequestStatusReportResponse`     |
| `GET /.well-known/jwks.json`            | anyone                           |                         | JWKS                              |

**`POST /v1/events`**

```
request:  { events: [Event without id, …] }          1 to 500 events
response: { results: [{ id, status: "stored" | "duplicate" }
                    | { id, status: "rejected", reason }, …] }   in request order
```

The receiver computes the IDs. A malformed event refuses the whole batch (`invalid_event`).
Well-formed events are judged one by one:

| Reason                 | Meaning                                                                 | Final |
| ---------------------- | ----------------------------------------------------------------------- | ----- |
| `foreign_app`          | Subject, actor or purpose of another app                                | yes   |
| `origin_not_allowed`   | The caller may not record this origin (an app server: `app` only)       | yes   |
| `missing_authority`    | The actor's authority does not cover the event type                     | yes   |
| `in_the_future`        | `occurredAt` is ahead of now by more than the skew window               | no    |
| `unknown_purpose`      | No manifest of the app declared the purpose, or the document is unknown | no    |
| `not_the_data_subject` | §6, who may record what                                                 | yes   |
| `wrong_instrument`     | §6, who may record what                                                 | yes   |
| `not_acceptable`       | §6, who may record what                                                 | yes   |
| `deadline_too_late`    | A request's `deadline` is more than 31 days after `occurredAt`          | yes   |

A sender offers an event again after a reason that is not final. A rejected event is not stored.

**`GET /v1/sync/root`** answers `{ root, buckets }` with exactly 256 bucket digests.

**`GET /v1/sync/buckets/{n}`**, `n` from 0 to 255 without leading zeros, answers
`{ bucket, digest, subjects: [{ subject, digest }] }`, subjects sorted by ID.

**`GET /v1/subjects/{subject}/events`** answers `{ subject, digest, events }`: all events of the
subject with their IDs, ordered by `occurredAt`, then `id`. Empty for a subject without events;
403 for another app's subject.

**`GET /v1/entitlements?subject=&org=`**

```
response: {
  subject, org?,
  manifest: Hash | null,          // the published manifest; null if none
  decisions: [{ purpose, instrument, revision, entitled, reason, party? }],
  prompts: [Prompt],              // §8
  evaluatedAt
}
```

**`GET /v1/entitlements/token`** takes the same query and answers `{ token, expiresAt }`.

**`POST /v1/apps/{app}/manifests`**

```
request:  { manifest, sections: [{ hash, text }], tier, effectiveAt? }
response: {
  manifest: Hash,
  tier: { declared, minimum },
  policyVersions: [{ id, version, state, revision }],
  review: { loweringProcessors: [name] }
}
```

`sections` carries the text of every section the manifest references, at most 200,000
characters each; each `hash` must be the section hash of its `text`. Core compares with the
base (below), refuses a violated revision rule and a declared tier below the minimum, and
creates pending policy versions. It answers 201 when versions were created and 200 for a repeat
of the base manifest. `effectiveAt` defaults to now and is not earlier than the latest
effective date among the app's approved versions.

Refusals of kind `invalid_manifest` carry `code`: `invalid` (with `issues`), `app_mismatch`,
`section_hash_mismatch`, `missing_section`, `no_document`, `unresolved_variable` (with
`variables`), `revision_rule` (with `errors`). `tier_too_low` carries `declared`, `minimum` and
`reasons`.

**`GET /v1/apps/{app}/manifests/current`**

```
response: {
  manifest, hash, publishedAt,
  deployment: { enabledPurposes: [purpose], skewWindowSeconds },
  revisions: { <purpose>: highest revision ever published }
}
```

404 while nothing is published. `deployment` holds what both sides must agree on to compute the
same state (§6, §8). `revisions` is the `history` of §4.

**`GET /v1/apps/{app}/manifests/base`** answers what core compares the app's next submission
with: the manifest approved to come into force last, otherwise the published one.

```
response: { manifest: Manifest | null, hash: Hash | null, inForce: boolean, revisions }
```

`inForce` is `true` when the base is the published manifest. `manifest` is `null` while the app
has neither.

**`GET /v1/apps/{app}/policy-versions`** lists, per document, locale and region, the version
that came into force last. Empty while nothing is published.

```
response: { policyVersions: [{ policy, document, locale, region, revision,
                               manifest, effectiveAt, tier, noticeFrom }] }
```

`tier` is the tier of the change that created the version. `noticeFrom` is the effective date
of the document's last version that was not an editorial change, or of its first version: a
subject who has seen no version that took effect at or after it is due a notice.

**`POST /v1/policy-versions/{id}/approve`** has an empty body; the approver is the
authenticated caller. It answers the version record with `approvedAt`, or `invalid_transition`.

**`POST /v1/requests/{id}/status`** lets the app report the status of a data-subject request
instead of waiting to be asked. `{id}` is core's request ID. The body is the document of
`GET /requests/{id}` (below). The answer is the request as core holds it:
`{ id, kind, status, deadline, completedAt }`, with `completedAt` `null` until core has recorded
the completion.

### Endpoints the app implements

Under the base URL the app registers at core. Core signs every call (§9).

| Method and path              | Request                                    | Response                |
| ---------------------------- | ------------------------------------------ | ----------------------- |
| `POST /export`               | `{ request, subject, deadline }`           | `{ id }`                |
| `POST /erase`                | `{ request, subject, purpose?, deadline }` | `{ id }`                |
| `GET /requests/{id}`         |                                            | `RequestStatusResponse` |
| `POST /webhooks`             | A webhook (below)                          | any 2xx                 |
| `GET /.well-known/jwks.json` |                                            | JWKS                    |

`request` is core's request ID. `{ id }` is the ID under which the app tracks the request; it
may reuse core's. An erasure with `purpose` erases only the data stored for that purpose.

```
RequestStatusResponse: {
  id, kind: "export" | "erasure",
  status: "pending" | "in_progress" | "completed" | "failed",
  completedAt?,
  download?: { url, expiresAt }      // completed exports
}
```

`download.url` is an `https:` URL of at most 2048 characters (`http:` only for `localhost`,
`127.0.0.1` and `[::1]`).

### Webhooks

A webhook is a signed `POST` to `/webhooks` under the app's base URL. The envelope is
`{ v: 0, id, sentAt, type, … }`. `id` (1 to 128 characters) is the same on every delivery
attempt; the app ignores an ID it has handled.

| `type`             | Further members                                                                                       | The app                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `sync.poke`        | `subjects: [subject]`                                                                                 | Exchanges those subjects (§7). An empty list means: read the manifest and the deployment's switches again |
| `policy.published` | `policy`, `document`, `locale`, `region`, `revision`, `manifest`, `effectiveAt`, `tier`, `noticeFrom` | Stores the version in force and reads the manifest                                                        |
| `request.created`  | `request`, `kind`, `subject`, `deadline`; optional `purpose`                                          | Records the request                                                                                       |

A lost webhook loses time only: `GET /v1/apps/{app}/policy-versions` lists what
`policy.published` would have announced, the scheduled sync finds changed events, and core
calls `/export` or `/erase` itself.

## 11. Versioning

- The protocol version is the integer in `v` of manifests, policy versions, events and webhooks
  and in the `Consentedge-Protocol` header. It is `0`.
- Version 0 makes no compatibility promise. A change that alters an ID or a digest invalidates
  stored records and needs a migration plan before it is made.
- Because hashed objects are strict (§1), every party must know a new member before any party
  sends it: release the schema package first, deploy core, then the apps.
- Additions to unhashed shapes (responses, webhooks, problem extensions) are compatible:
  receivers ignore members they do not know. Removing or renaming a member is not. Request
  bodies (`POST /v1/events`, manifest submission, `/export`, `/erase`) are strict like hashed
  objects: an unknown member is refused.
- The declaration format under `privacy/` and the plugin API are versioned on their own; see
  [CONTRIBUTING.md](CONTRIBUTING.md) and `packages/plugin-api`.

## Glossary

| Term               | Meaning                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Actor              | The person who performed an act. Always a person subject                                                                  |
| App                | A product covered by a deployment, known by its slug                                                                      |
| Authority          | The scopes an actor holds for a subject, as the app asserts them                                                          |
| Catalogue          | Purposes and texts of third-party vendors, `cat/<vendor>/<name>`                                                          |
| Core               | The Worker that holds a deployment's records and answers this protocol                                                    |
| Data class         | `personal`, `confidential` or `public`                                                                                    |
| Data item          | A named piece of data, such as `contact.email`                                                                            |
| Data owner         | Whose data a purpose handles: a `person`, an `organisation`, or `public`                                                  |
| Declaration        | The machine-readable description of one purpose                                                                           |
| Deployment         | One installation of core, run by one deployer for one or more apps                                                        |
| Derived store      | A store whose content is computed from other stores                                                                       |
| Document           | A legal text made of sections: privacy notice, terms, processing agreement, data-use terms                                |
| Entitlement        | The decision that a purpose may run for a subject now                                                                     |
| Event              | An immutable record of one act                                                                                            |
| Feature            | A capability of an app that needs one or more purposes. Entitled when all of them are                                     |
| Gate               | Edge middleware that enforces entitlements in front of an origin. Not built                                               |
| Grant              | The current state of one subject for one purpose, computed from events                                                    |
| Instrument         | What permits a purpose: consent, contract, and the others of §3                                                           |
| Lowering processor | Code that turns data into a less sensitive form, such as an aggregate                                                     |
| Manifest           | An app's declarations and section hashes at one commit                                                                    |
| Operation          | What a purpose does with a data item: `collect`, `store`, `use`, `share`                                                  |
| Policy version     | An immutable snapshot of a document for one locale and region                                                             |
| Privacy contact    | The administrator who approves policy versions                                                                            |
| Prompt             | Something a subject has yet to be asked or shown                                                                          |
| Purpose            | One reason for which an app processes data                                                                                |
| Request            | A data-subject request: export or erasure                                                                                 |
| Revision           | A counter on a purpose or a document. Raised only by a breaking change; grants and acceptances are valid for one revision |
| Section            | The text of one purpose, or a block a deployer adds to a document                                                         |
| Skew window        | The time within which a grant after a withdrawal does not count                                                           |
| Store              | A place where data rests                                                                                                  |
| Subject            | Whom a record is about: a device, a person or an organisation                                                             |
| Tier               | The weight of a change: `editorial`, `additive`, `breaking`                                                               |

## Test vectors

`h(x)` is `sha256:` followed by the hex digit `x` 64 times. The tests of the schema package
check these values; they were computed with a separate implementation.

| Input                                                                                                     | Result                                                                    |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Canonical hash of `{}`                                                                                    | `sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a` |
| Hash of the empty string (empty bucket)                                                                   | `sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| Section hash of `"Wir nutzen KI.\n\nZeile zweié"`                                                         | `sha256:25d51d567d72b333087de7fdf05067f089355b2b75382622942331f7fad1326e` |
| Subject digest of `[h(a)]`                                                                                | `sha256:9f447b1b473d359884f2b8541a1ad0b7d194ed59b79e8eee48047ec4830564fd` |
| Subject digest of `[h(b), h(a)]`                                                                          | `sha256:cb6e5d6424eb09d95d48672779cf707c2500440d8775f27db011b948086bb9c2` |
| Bucket of `person:example/8841`, `org:example/inst_5512`, `device:sub_3kTm`                               | 177, 79, 249                                                              |
| Bucket digest of `person:example/8841` with events `h(a)`, `h(b)` and `org:example/inst_5512` with `h(a)` | `sha256:ff3174e6a49b51a7364651de77fbb0d3e0e067054ed345d8396c0204e89609fa` |
| Root of 256 empty buckets                                                                                 | `sha256:9166145287acc1d78ecd4799d341106e83e43643f3a3e583f3c953d09c8276eb` |
| Root for the two subjects above plus `device:sub_3kTm` with `h(c)`                                        | `sha256:4482674eb33958c66378b4bd2ed5be5ccc511a42434fb7508df5e744e7e8d0b1` |

An event. Its canonical form is the following line, with `h(e)` and `h(5)` written out:

```
{"actor":"person:example/8841","authority":["consent.manage"],"context":{"locale":"de","region":"DE"},"occurredAt":"2026-11-28T17:00:00.000Z","origin":"app","policy":"h(e)","purpose":"example/newsletter","revision":1,"section":"h(5)","subject":"person:example/8841","type":"granted","v":0}
```

Its ID is `sha256:d273ec03a966f75b7f1158a8a1086cf4d9386166c6b4140f694c76bd422865ca`.

A policy version:

```
{ "v": 0, "document": "privacy_notice", "locale": "de", "region": "EU",
  "sections": [h(a), h(1), h(c)], "manifest": h(7), "catalogue": "3a9f0c1",
  "effectiveAt": "2026-12-15T00:00:00.000Z" }
```

Its ID is `sha256:bf8864bbca1e5362be9b8ecb7f537fa5abc36eeb6d2abc43e9f34d26e9d400b4`.
