# @consentedge/schema

The consentedge protocol (version 0) as types, Valibot schemas and pure functions. Core, the SDK
and the CLI take every protocol type, route, header name, hash and digest from here.

**The protocol itself is described in [PROTOCOL.md](../../PROTOCOL.md)** at the repository
root: conventions, identifiers, manifest, tiers, events, the digest encoding byte for byte,
entitlements, tokens, every endpoint, and test vectors. This README is the guide to the package.

Pure TypeScript. Runs in Workers and in Node 22: WebCrypto and web APIs only, no `node:` imports,
no I/O except a `fetch` the caller injects. Hashing and signing are asynchronous because WebCrypto
is.

```ts
import { computeGrant, entitled, eventId, parseEvent, ROUTES } from "@consentedge/schema";
```

## Commands

```sh
pnpm --filter @consentedge/schema typecheck
pnpm --filter @consentedge/schema test
```

## Modules

Everything is exported from the package root. One file per concern in `src/`. The section
numbers are those of PROTOCOL.md.

| File                                                                            | §        | Main exports                                                                                                                                                                           |
| ------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version.ts`                                                                    | 1, 11    | `PROTOCOL_VERSION`, `PROTOCOL_HEADER`, `ENTITLEMENTS_HEADER`, `SIGNATURE_HEADER`, `JWKS_PATH`, `isSupportedProtocol`                                                                   |
| `canonical.ts`                                                                  | 1        | `canonicalize` (RFC 8785), `CanonicalizationError`, `JsonValue`                                                                                                                        |
| `hash.ts`                                                                       | 1        | `Hash`, `HashSchema`, `asHash`, `hashString`, `hashCanonical`, `sha256Bytes`                                                                                                           |
| `time.ts`                                                                       | 1        | `Timestamp`, `TimestampSchema`, `toTimestamp`, `timestampMs`                                                                                                                           |
| `problem.ts`                                                                    | 1        | `problem`, `isProblem`, `problemCode`, `PROBLEM_CODES`, `PROBLEM_CONTENT_TYPE`, `withoutReceived`                                                                                      |
| `enums.ts`                                                                      | glossary | `SUBJECT_KINDS`, `DATA_CLASSES`, `DATA_OWNERS`, `INSTRUMENTS`, `OPERATIONS`, `TIERS`, `EVENT_TYPES`, `ORIGINS`, `AUTHORITY_SCOPES`, `POLICY_VERSION_STATES`, `DOCUMENTS`               |
| `identifiers.ts`                                                                | 2        | `AppSlugSchema`, `SubjectSchema`, `PurposeIdSchema`, `parseSubject`, `formatSubject`, `subjectKind`, `subjectApp`, `parsePurpose`                                                      |
| `locale.ts`, `duration.ts`                                                      | 2, 3     | `LocaleSchema`, `RegionSchema`; `DurationSchema`, `durationSeconds`                                                                                                                    |
| `section.ts`                                                                    | 3        | `normalizeSectionText`, `hashSection`                                                                                                                                                  |
| `manifest.ts`                                                                   | 3        | `ManifestSchema`, `PurposeSchema`, `StoreSchema`, `LoweringSchema`, `FeatureSchema`, `hashManifest`                                                                                    |
| `manifest-validate.ts`                                                          | 3        | `validateManifest`, `storePurposes`                                                                                                                                                    |
| `tiers.ts`                                                                      | 4        | `computeMinimumTier`, `compareTiers`, `maxTier`, `tierAtLeast`                                                                                                                         |
| `policy-version.ts`                                                             | 5        | `PolicyVersionSchema`, `DocumentSchema`, `policyVersionId`, `canTransition`, `isDueForPublication`                                                                                     |
| `events.ts`                                                                     | 6        | `EventSchema`, `StoredEventSchema`, `parseEvent`, `eventId`, `withEventId`, `verifyEventId`, `REQUIRED_AUTHORITY`, `hasRequiredAuthority`                                              |
| `record-rules.ts`                                                               | 6        | `recordRefusal`, `isObjectable`, `NOTICE_DOCUMENT`                                                                                                                                     |
| `grant.ts`                                                                      | 6        | `computeGrant`, `computeGrants`, `computeAcceptance`, `DEFAULT_SKEW_WINDOW_MS`                                                                                                         |
| `sync.ts`                                                                       | 7        | `subjectDigest`, `bucketOf`, `bucketDigest`, `rootDigest`, `computeSyncState`, `diffBuckets`, `diffSubjects`, `diffEvents`                                                             |
| `entitlements.ts`                                                               | 8        | `entitled`, `ENTITLEMENT_REASONS`                                                                                                                                                      |
| `jwk.ts`, `jws.ts`, `jwks.ts`, `base64url.ts`, `auth-error.ts`, `unverified.ts` | 1, 9     | Key generation and import, `signJwt`, `verifyJwt`, `verifyWithJwks`, `fetchJwks`, `remoteJwks`, `AuthError`                                                                            |
| `tokens.ts`                                                                     | 8, 9     | Claim schemas; `signAppToken`, `verifyAppToken`, `signIdentityToken`, `verifyIdentityToken`, `signEntitlementToken`, `verifyEntitlementToken`; `matchesCiTrust`, `matchesCiRepository` |
| `request-signing.ts`                                                            | 9        | `signRequest`, `verifySignedRequest`                                                                                                                                                   |
| `routes.ts`                                                                     | 10       | `ROUTES`, `APP_ROUTES`, `buildPath`                                                                                                                                                    |
| `api/*.ts`                                                                      | 7, 8, 10 | A schema and a type for every request, response and webhook body                                                                                                                       |

## Conventions of the package

- Schemas are named `XSchema`; the parsed type is `X`.
- `Hash` is a branded string: get one from a hashing function, from a parsed schema, or with
  `asHash`. `ManifestInput`, `EventInput` and `PolicyVersionInput` are the same shapes with plain
  strings, for building values by hand.
- The verify functions throw `AuthError` with a `code`. Everything else returns results, or
  throws `TypeError` or `RangeError` on misuse.
- Schemas of hashed objects (manifest, policy version, event) are strict objects. Schemas of
  responses and webhooks are plain objects: unknown members are dropped, so additions are
  compatible.
- Error messages never repeat the value received (`withoutReceived`).
- `REQUIRED_AUTHORITY` and `recordRefusal` are helpers the schemas do not enforce. Core's
  intake, core's user API and the SDK call them.

## Changing the protocol

Follow "Add a protocol field" in [CONTRIBUTING.md](../../CONTRIBUTING.md). In short:

1. Change the schema here, with tests in `test/`. A change to a hash or digest needs a new fixed
   vector, computed with a separate implementation.
2. Update PROTOCOL.md in the same commit. It is the reference for independent implementations,
   so it must say what this package does.
3. Then change core, the SDK and the CLI. They must not redeclare anything.

Where the protocol had to choose (character sets, which changes are editorial, what a missing
`retention` means), the choice is stated in PROTOCOL.md as part of the rule. Each can still
change while the protocol is at version 0; the ones marked **hash** change IDs or digests.

## Tests

Vitest in Node. `test/conventions.test.ts` and `test/sync.test.ts` hold the fixed vectors;
`test/fixtures.ts` builds the sample manifest, events and keys the other files share.
