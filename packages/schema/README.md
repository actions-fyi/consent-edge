# @consentedge/schema

The consentedge protocol (version 0) as types,
Valibot schemas and pure functions. Core, the SDK and the CLI take every protocol type, route,
header name, hash and digest from here.

Pure TypeScript. Runs in Workers and in Node 22: WebCrypto and web APIs only, no `node:` imports,
no I/O except a `fetch` the caller injects. Hashing and signing are asynchronous because WebCrypto
is.

```ts
import { computeGrant, entitled, eventId, parseEvent, ROUTES } from "@consentedge/schema";
```

## Modules

Everything is exported from the package root. One file per concern in `src/`.

| File                                                                            | Protocol    | Exports                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version.ts`                                                                    | §1, §11     | `PROTOCOL_VERSION`, `PROTOCOL_HEADER`, `ENTITLEMENTS_HEADER`, `SIGNATURE_HEADER`, `JWKS_PATH`, `isSupportedProtocol`                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `canonical.ts`                                                                  | §1          | `canonicalize` (RFC 8785), `CanonicalizationError`, `JsonValue`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `hash.ts`                                                                       | §1          | `Hash`, `HashSchema`, `isHash`, `asHash`, `hashHex`, `sha256Hex`, `sha256Bytes`, `hashString`, `hashCanonical`, `bytesToHex`                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `time.ts`                                                                       | §1          | `Timestamp`, `TimestampSchema`, `isTimestamp`, `toTimestamp`, `timestampMs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `problem.ts`                                                                    | §1          | `Problem`, `ProblemSchema`, `problem`, `isProblem`, `problemType`, `problemCode`, `PROBLEM_CODES`, `PROBLEM_DEFAULTS`, `PROBLEM_CONTENT_TYPE`                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `enums.ts`                                                                      | glossary    | `SUBJECT_KINDS`, `DATA_CLASSES`, `DATA_OWNERS`, `INSTRUMENTS`, `OPERATIONS`, `TIERS`, `EVENT_TYPES`, `ORIGINS`, `AUTHORITY_SCOPES`, `POLICY_VERSION_STATES`, `DOCUMENTS`, their types and schemas, `AuthoritySchema`                                                                                                                                                                                                                                                                                                                                                              |
| `identifiers.ts`                                                                | §2          | `AppSlugSchema`, `isAppSlug`; `SubjectSchema`, `PersonSubjectSchema`, `OrganisationSubjectSchema`, `parseSubject`, `formatSubject`, `isSubject`, `subjectKind`, `subjectApp`; `PurposeIdSchema`, `parsePurpose`, `formatPurpose`, `isPurpose`; `CATALOGUE_PREFIX`                                                                                                                                                                                                                                                                                                                 |
| `locale.ts`, `duration.ts`                                                      | §3, §5      | `LocaleSchema`, `RegionSchema`; `DurationSchema`, `isDuration`, `durationSeconds`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `section.ts`                                                                    | §3          | `normalizeSectionText`, `hashSection`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `manifest.ts`                                                                   | §3          | `ManifestSchema`, `PurposeSchema`, `StoreSchema`, `LoweringSchema`, `FeatureSchema`, `SectionRefSchema`, `DataItemSchema`, `StoreIdSchema`, `NameSchema`, their types, `ManifestInput`, `hashManifest`                                                                                                                                                                                                                                                                                                                                                                            |
| `manifest-validate.ts`                                                          | §3          | `validateManifest`, `storePurposes`, `ManifestIssue`, `ManifestValidation`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `tiers.ts`                                                                      | §4          | `computeMinimumTier`, `compareTiers`, `maxTier`, `tierAtLeast`, `TierResult`, `TierReason`, `TierError`                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `policy-version.ts`                                                             | §5          | `PolicyVersionSchema`, `DocumentSchema`, `policyVersionId`, `canTransition`, `isDueForPublication`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `events.ts`                                                                     | §6          | `EventSchema`, `StoredEventSchema`, `EventRecord`, `StoredEvent`, `EventInput`, `parseEvent`, `eventId`, `withEventId`, `verifyEventId`, `isGrantEvent`, `isDocumentEvent`, `isRequestEvent`, `GRANT_EVENT_TYPES`, `DOCUMENT_EVENT_TYPES`, `REQUEST_EVENT_TYPES`, `REQUIRED_AUTHORITY`, `hasRequiredAuthority`, `RequestIdSchema`, `EventContextSchema`                                                                                                                                                                                                                           |
| `grant.ts`                                                                      | §6 State    | `computeGrant`, `computeGrants`, `computeAcceptance`, `Grant`, `GrantState`, `GRANT_STATES`, `Acceptance`, `DEFAULT_SKEW_WINDOW_MS`                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `sync.ts`                                                                       | §7          | `subjectDigest`, `bucketOf`, `bucketDigest`, `rootDigest`, `computeSyncState`, `diffBuckets`, `diffSubjects`, `diffEvents`, `BUCKET_COUNT`                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `entitlements.ts`                                                               | §8          | `entitled`, `EntitlementInput`, `EntitlementDecision`, `PartyState`, `ENTITLEMENT_REASONS`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `jwk.ts`, `jws.ts`, `jwks.ts`, `base64url.ts`, `auth-error.ts`, `unverified.ts` | §1, §9      | `generateEd25519KeyPair`, `exportPublicJwk`, `exportPrivateJwk`, `importPublicJwk`, `importPrivateJwk`, `ed25519Thumbprint`, `jwkAlgorithm`, `JwkSchema`, `JwksSchema`; `signJws`, `verifyJws`, `decodeJws`, `signJwt`, `verifyJwt`, `checkJwt`, `parseClaims`; `verifyWithJwks`, `fetchJwks`, `remoteJwks`, `JwksSource`, `FetchLike`; `AuthError`; `unverifiedIssuer`; `base64UrlEncode`, `base64UrlDecode`                                                                                                                                                                     |
| `tokens.ts`                                                                     | §8, §9      | `AppTokenClaimsSchema`, `IdentityTokenClaimsSchema`, `EntitlementTokenClaimsSchema`, `CiTokenClaimsSchema`; `signAppToken`, `verifyAppToken`, `signIdentityToken`, `verifyIdentityToken`, `signEntitlementToken`, `verifyEntitlementToken`; `matchesCiTrust`, `GITHUB_OIDC_ISSUER`, `TOKEN_TYPES`, `MAX_TOKEN_LIFETIME_SEC`                                                                                                                                                                                                                                                       |
| `request-signing.ts`                                                            | §9          | `signRequest`, `verifySignedRequest`, `RequestSignatureClaimsSchema`, `REQUEST_SIGNATURE_TTL_SEC`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `routes.ts`                                                                     | §7, §8, §10 | `ROUTES`, `APP_ROUTES`, `buildPath`, `Route`, `RouteParams`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `api/*.ts`                                                                      | §7, §8, §10 | A schema and a type for every request and response body: `EventsBatchRequest/Response`, `SyncRootResponse`, `SyncBucketResponse`, `SubjectEventsResponse`, `BucketParamSchema`, `EntitlementsQuery`, `EntitlementsResponse`, `EntitlementTokenResponse`, `ManifestSubmitRequest/Response`, `ManifestCurrentResponse`, `PolicyVersionApproveRequest/Response`, `PolicyVersionRecord`, `ExportRequest`, `EraseRequest`, `RequestAcceptedResponse`, `RequestStatusResponse`, `SyncPokeWebhook`, `PolicyPublishedWebhook`, `RequestCreatedWebhook`, `Webhook` (each with a `…Schema`) |

Schemas are named `XSchema`; the parsed type is `X`. `Hash` is a branded string: get one from a
hashing function, from a parsed schema, or with `asHash`. `ManifestInput`, `EventInput` and
`PolicyVersionInput` are the same shapes with plain strings, for building values by hand.

The verify functions throw `AuthError` with a `code`. Everything else returns results or throws
`TypeError`/`RangeError` on misuse.

## Hashing and digests, byte for byte

Independent implementations must agree on these. All hashes are SHA-256, written
`sha256:` followed by 64 lowercase hex digits. Strings are hashed as UTF-8.

| Thing                           | Input to SHA-256                                                                                                                                                |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manifest, policy version, event | The RFC 8785 canonical form of the object. For an event, without `id`                                                                                           |
| Section                         | The text after normalisation: NFC; `CR LF` and `CR` to `LF`; spaces and tabs removed before each `LF` and at the end; all `LF` at the end removed               |
| Subject digest                  | The subject's event IDs in written form (`sha256:<hex>`, 71 ASCII characters each), deduplicated, sorted ascending by code unit, concatenated without separator |
| Bucket number                   | First byte (0 to 255) of the SHA-256 of the subject ID                                                                                                          |
| Bucket digest                   | For each `(subject, digest)` pair, sorted ascending by subject: `<subject> LF <digest> LF`, concatenated. Empty bucket: the empty string                        |
| Root                            | The 256 bucket digests in written form, in bucket order 0 to 255, concatenated without separator                                                                |

A subject without events is not part of any bucket.

Test vectors (`h(x)` is `sha256:` followed by the hex digit `x` 64 times):

| Input                                                                                                      | Result                                                                    |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `hashCanonical({})`                                                                                        | `sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a` |
| Hash of the empty string (empty bucket)                                                                    | `sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `eventId` of the event in protocol §6 with `section: h(5)`, `policy: h(e)`                                 | `sha256:d273ec03a966f75b7f1158a8a1086cf4d9386166c6b4140f694c76bd422865ca` |
| `policyVersionId` of the object in protocol §5 with `sections: [h(a), h(1), h(c)]`, `manifest: h(7)`       | `sha256:bf8864bbca1e5362be9b8ecb7f537fa5abc36eeb6d2abc43e9f34d26e9d400b4` |
| `hashSection("Wir nutzen KI.\n\nZeile zweié")`                                                             | `sha256:25d51d567d72b333087de7fdf05067f089355b2b75382622942331f7fad1326e` |
| `subjectDigest([h(a)])`                                                                                    | `sha256:9f447b1b473d359884f2b8541a1ad0b7d194ed59b79e8eee48047ec4830564fd` |
| `subjectDigest([h(b), h(a)])`                                                                              | `sha256:cb6e5d6424eb09d95d48672779cf707c2500440d8775f27db011b948086bb9c2` |
| `bucketOf` of `person:example/8841`, `org:example/inst_5512`, `device:sub_3kTm`                            | 177, 79, 249                                                              |
| `bucketDigest` of `person:example/8841` with events `h(a)`, `h(b)` and `org:example/inst_5512` with `h(a)` | `sha256:ff3174e6a49b51a7364651de77fbb0d3e0e067054ed345d8396c0204e89609fa` |
| `rootDigest` of 256 empty buckets                                                                          | `sha256:9166145287acc1d78ecd4799d341106e83e43643f3a3e583f3c953d09c8276eb` |
| Root for the two subjects above plus `device:sub_3kTm` with `h(c)`                                         | `sha256:4482674eb33958c66378b4bd2ed5be5ccc511a42434fb7508df5e744e7e8d0b1` |

The tests check these values; they were computed with a separate implementation.

## Grant state

`computeGrant(events, { currentRevision, skewWindowMs })` reads protocol §6 "State" like this:

1. Take the `granted`, `withdrawn` and `objected` events. An ID counts once.
2. Order by `occurredAt`, then by `id` (string comparison).
3. A `granted` event is set aside if a `withdrawn` or `objected` event precedes it in that order
   by at most the skew window (the bound is inclusive). The last event not set aside decides.
4. If the deciding event is `granted` for another revision, the state is `outdated`. Withdrawals
   and objections hold whatever their revision.

So a withdrawal followed by a grant two minutes later stays withdrawn, and a further grant ten
minutes later is granted again. At the same instant the withdrawal wins whatever the IDs.

## Choices not in the specification

The protocol is a draft. Where it is silent, this package chose the simplest thing. Each choice
can be changed while the protocol is at version 0; the ones marked **hash** change IDs or digests.

### Conventions and identifiers

1. **Canonicalisation input.** `canonicalize` accepts plain objects, arrays, strings, finite
   numbers, booleans and `null`. Properties whose value is `undefined` are left out. Everything
   else throws, including lone surrogates (RFC 8785 requires that).
2. **Timestamps** have exactly three fractional digits and the suffix `Z`. Other RFC 3339 forms of
   the same instant are rejected, so that string order equals time order. **hash**
3. **App slug:** 1 to 64 of `a-z 0-9 -`, not starting or ending with `-`. `cat` is reserved for
   catalogue purposes.
4. **Subject IDs:** `device:<id>`, `person:<app>/<id>`, `org:<app>/<id>`, with `<id>` 1 to 128
   characters of `A-Z a-z 0-9 . _ ~ -`. The organisation prefix is `org`, as in the protocol's
   example; the kind is called `organisation`. The character set excludes `@`, so an email address
   is not a valid ID. Apps with other ID characters must encode them.
5. **Purpose IDs:** `<app>/<name>` and `cat/<vendor>/<name>`; vendor and name follow the app slug
   rule.
6. **Problem types** are `urn:consentedge:problem:<code>` with the codes in `PROBLEM_CODES`.
7. **Locale and region.** Locale: a BCP 47 tag in its common shape (`de`, `en-GB`). Region: two
   capital letters, optionally `-` and a subdivision (`EU`, `DE`, `US-CA`).

### Manifest

8. **Strictness.** Manifest, policy version and event schemas reject unknown members, so the
   hashed content is exactly what the schema knows. A new optional member needs a release of this
   package first.
9. **Required and optional members.** `purposes`, `stores` and `lowering` are required and may be
   empty. In a purpose, `retention`, `routes`, `cookies` and `section` are optional. In a store,
   `subjectKey` and `derivedFrom` are optional. **hash**
10. **Formats.** `commit`: 7 to 64 hex digits. Data item: dot-separated lowercase segments. Store
    ID: `<kind>:<name>`. Recipient, processor, feature and lowering target names: lowercase with
    `. _ -`. `retention`: an ISO 8601 duration with integer components. `lowering[].to` is an
    uninterpreted name (`aggregate` in the example).
11. **Features.** The glossary defines features and the tier table mentions them, but the manifest
    example has none. The manifest has an optional `features: [{ id, purposes }]`.
12. **Section variants.** A section may carry `regions` and `locale` (implementation note
    Protocol 12.6). A purpose still has one `section`, so the manifest cannot yet hold two
    language variants of one purpose's text. Not solved here.
13. **Section normalisation.** "Trailing whitespace" means spaces and tabs at the end of each
    line, and all newlines at the end of the text. Other Unicode spaces are kept. **hash**
14. **"A derived store's purposes must each be permitted for every source."** A store is derived
    when it has `derivedFrom`. Its purposes are all purposes its items name. A purpose is
    permitted for a source when the source is a store declared in the same manifest and at least
    one of that store's items names the purpose. A `derivedFrom` entry that is not a declared
    store (`github:commits` in the protocol's example) cannot be checked; it gives the warning
    `undeclared_source`.
15. **Further checks.** Errors: duplicate purpose, store, lowering processor or feature IDs; a
    purpose that belongs to another app; a store that derives from itself or is part of a cycle.
    Warning: a store item names a purpose that does not declare the operation `store` on that
    item.

### Tiers

16. **Changes the table does not list.** Narrowing (recipient, data item, operation or cookie
    removed; retention shortened; required made optional), a removed purpose or feature, and
    changes to routes, the section's path, locale or regions are `editorial`. A changed `class`
    or `owner` is `breaking`. A new cookie is treated like a new data item. A new feature, or a
    feature that needs a further purpose, is `additive`. Store changes do not move the tier.
17. **Which instrument decides** for "on a `consent` purpose": the instrument in the new manifest.
18. **Retention.** For comparison a year is 365 days and a month 30 days. No `retention` means no
    limit: removing it is "lengthened", adding it is narrowing.
19. **Revision rules.** Errors: a breaking change without a raised revision; a revision raised
    without another breaking change (glossary: "Raised only by a breaking change"); a decreased
    revision. A revision may rise by more than one. A new purpose may start at any revision.
20. **Lowering processors** are flagged when new or when their `to` changed.
21. **No change** gives tier `editorial` with no reasons.

### Policy versions

22. `catalogue` is optional (an integrated-only deployment has no catalogue). `document` is any
    lowercase slug; `DOCUMENTS` lists the four the glossary names.
23. **Lifecycle.** `pending → approved`, `pending → rejected`, `approved → published`. An approved
    version cannot be rejected; `published` and `rejected` are final.

### Events

24. **Members per type.** Purpose-level events (`granted`, `withdrawn`, `objected`) carry
    `purpose` and `revision`, optionally `section` and `policy`. Document-level events carry
    `document` and `policy`, and no `purpose` member at all ("empty" is read as absent).
    `accepted` also carries `revision`. Request events carry `request`; `request_export` and
    `request_erasure` a `deadline`; `request_erasure` optionally one `purpose`. **hash**
25. **Document revision.** Protocol §8 speaks of a document "accepted at its current revision",
    but only purposes have revisions. This package assumes a counter per app and document that
    core keeps beside the policy version, outside its hashed content, and raises when it publishes
    a version that follows from a breaking change. `accepted` events name it, the
    `policy.published` webhook and `PolicyVersionRecord` carry it, and `entitled` compares against
    it. How core derives it is core's decision. **Open; needs the maintainer.**
26. **Actor and authority.** `actor` is a person. A device subject has no actor. `actor` and
    `authority` appear only together; `authority` is a non-empty list of distinct scopes. Events
    without an actor are allowed for any subject (for example `request_completed` recorded by
    core).
27. **Authority per event type** (`REQUIRED_AUTHORITY`, a helper; the schema does not enforce it):
    `accepted` needs `terms.accept`; `granted` and `withdrawn` need `consent.manage`; `objected`
    needs `privacy.manage`; `request_export` and `request_erasure` need `data.request`.
28. **Request IDs:** 1 to 64 of `A-Z a-z 0-9 _ -`. `context` has only `locale` and `region`.
29. **Grant states.** `granted`, `outdated` (the deciding grant is for another revision),
    `withdrawn`, `objected`, `none`. The skew rule is read as described under "Grant state".
30. **Acceptance** (`computeAcceptance`) cannot be taken back: a document is accepted when any
    `accepted` event names the current revision.

### Entitlements

31. **A person within an organisation.** The instrument's condition is evaluated for the
    organisation and for the person, and both must hold: for `consent` both grants, for `contract`
    both acceptances, for `legitimate_interest` and `source_terms` neither objected. For
    `processor_agreement` and `confidentiality_terms` the condition is about the organisation
    only. Without an organisation those two give `organisation_required`.
32. **Inputs are resolved state**, not events: the caller passes the grant and the accepted
    revision. `entitled` returns a reason code and, on failure, whose condition failed.

### Authentication

33. **Token types.** Each kind of token has its own `typ` header (`TOKEN_TYPES`) and is rejected
    as any other kind.
34. **Claims the protocol does not list.** App token: `iss` (the app slug), `aud` (core's origin),
    `exp`; optional `iat`, `jti`. Identity token: `iss` (the app slug) in addition to the listed
    claims; `sub`, `sbj` and `org` must belong to that app. Entitlement token: `iss`, `sub`,
    optional `org`, `ent` (the entitled purposes), optional `manifest`, `iat`, `exp`.
35. **"At most 5 minutes"** is checked as `exp ≤ now + 300 s`, plus a clock tolerance of 30
    seconds by default. `iat` is not required.
36. **Request signing.** A JWT in the `Consentedge-Signature` header with `htm` (method), `htu`
    (full URL, including the query), `bh` (hash of the body bytes), `iss`, `aud`, `iat`, `exp`
    (60 seconds by default), `jti`. Replay protection by `jti` is the receiver's job.
37. **RS256.** The package signs with EdDSA only. It can verify RS256 when the caller asks
    (`algorithms: ["RS256"]`), because GitHub Actions OIDC and Cloudflare Access tokens use it.
38. **Key IDs** default to the RFC 7638 thumbprint. Key sets are not cached here.

### Endpoints

39. **`POST /v1/events`** takes `{ events }` without IDs (1 to 500) and answers one result per
    event: `stored`, `duplicate`, or `rejected` with a reason. A malformed event refuses the whole
    batch.
40. **Entitlements** take the query parameters `subject` and `org`. The response lists a decision
    per purpose and the prompts `consent`, `acceptance` and `notice`.
41. **Manifest submission** carries `{ manifest, sections: [{ hash, text }], tier, effectiveAt? }`.
    The approve request has an empty body; the approver is the authenticated caller.
42. **App endpoints.** `POST /export` and `POST /erase` take core's request ID, the subject and
    the deadline, and return the ID under which the app tracks the request. Request states:
    `pending`, `in_progress`, `completed`, `failed`.
43. **Webhooks** are a signed `POST` to `/webhooks` under the app's base URL, with the envelope
    `{ v, id, sentAt, type, … }`.
44. **Route parameters** use `:name`; `buildPath` percent-encodes values (subjects contain `:` and
    `/`). `/.well-known/jwks.json` is in both route maps.
45. **`GET /v1/apps/{app}/policy-versions`** (not in the draft) lists, for every document, locale
    and region of the app, the policy version that came into force last, with the members of the
    `policy.published` webhook: `policy`, `document`, `locale`, `region`, `revision`, `manifest`,
    `effectiveAt`. An app reads it during sync, so a webhook it missed is caught up. Core accepts
    the app's own token or a trusted CI token, as for the published manifest.
46. **`POST /v1/requests/{id}/status`** (not in the draft) lets the app report the status of a
    data-subject request to core instead of waiting to be asked. `{id}` is core's request ID; the
    body is the document of `GET /requests/{id}`. The answer is the request as core holds it:
    `id`, `kind`, `status`, `deadline`, `completedAt` (`null` until completion is recorded).
