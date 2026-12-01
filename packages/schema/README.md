# @consentedge/schema

The consentedge protocol (version 0) as types, Valibot schemas and pure functions. Core, the
middleware, the SDK and the CLI take every protocol type, route, header name, hash and digest from
here.

**The protocol itself is described in [PROTOCOL.md](../../PROTOCOL.md)** at the repository
root: conventions, identifiers, the `PRIVACY.md` format, policy versions, consent records and
their proof, entitlements, the middleware contract, the data-path graph, every endpoint, and test
vectors. This README is the guide to the package.

Pure TypeScript. Runs in Workers and in Node 22: WebCrypto and web APIs only, no `node:` imports,
no I/O except a `fetch` the caller injects. Hashing and signing are asynchronous because WebCrypto
is.

```ts
import { entitled, parsePrivacyMd, renderPolicy, ROUTES } from "@consentedge/schema";
```

## Commands

```sh
pnpm --filter @consentedge/schema typecheck
pnpm --filter @consentedge/schema test
pnpm --filter @consentedge/schema regions   # after changing the pinned @c15t/schema
```

## Modules

Everything is exported from the package root. One file per concern in `src/`. The section
numbers are those of PROTOCOL.md.

| File                                                                            | §        | Main exports                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version.ts`                                                                    | 1, 14    | `PROTOCOL_VERSION`, `PROTOCOL_HEADER`, `SIGNATURE_HEADER`, `JWKS_PATH`, `isSupportedProtocol`                                                                                                                                                                                     |
| `canonical.ts`                                                                  | 1        | `canonicalize` (RFC 8785), `CanonicalizationError`, `JsonValue`                                                                                                                                                                                                                   |
| `hash.ts`                                                                       | 1        | `Hash`, `HashSchema`, `asHash`, `hashString`, `hashCanonical`, `sha256Bytes`                                                                                                                                                                                                      |
| `time.ts`                                                                       | 1        | `Timestamp`, `TimestampSchema`, `toTimestamp`, `timestampMs`                                                                                                                                                                                                                      |
| `problem.ts`                                                                    | 1, 12    | `problem`, `isProblem`, `problemCode`, `PROBLEM_CODES`, `consentRequiredProblem`, `declarationNotOfferedProblem`, `withoutReceived`                                                                                                                                               |
| `enums.ts`                                                                      |          | `SUBJECT_KINDS`, `DATA_OWNERS`, `OPERATIONS`, `TIERS`, `EVENT_TYPES`, `ORIGINS`, `AUTHORITY_SCOPES`, `POLICY_SOURCES`, `POLICY_VERSION_STATES`                                                                                                                                    |
| `identifiers.ts`                                                                | 2        | `AppSlugSchema`, `SubjectSchema`, `DeclarationIdSchema`, `DeclarationIdListSchema`, `parseSubject`, `formatSubject`, `subjectKind`, `subjectApp`, `RESERVED_DECLARATION_ID`                                                                                                       |
| `locale.ts`, `duration.ts`                                                      | 2, 3     | `LocaleSchema`, `RegionSchema`; `DurationSchema`, `durationSeconds`                                                                                                                                                                                                               |
| `patterns.ts`                                                                   | 3        | Name, host and script patterns: `matchesNamePattern`, `matchesHostPattern`, `matchesScriptPattern`, `normalizeHost`, `scriptSource`, the `…Problem` functions and schemas                                                                                                         |
| `zones.ts`, `request-path.ts`                                                   | 3, 8, 13 | `ZonePatternSchema`, `matchesZonePattern`, `zonePath`, `isActiveAt`, `activeDeclarations`, `isZoned`, `routeWithinZones`, `zonesWithin`, `routeZoneIssues`; `normalizeRequestPath`                                                                                                |
| `deletion.ts`                                                                   | 3, 12    | `DeletionRuleSchema`, `parseDeletionRule`, `formatDeletionRule`, `deletionFor`, `deletionGuidance`, `HOLDING_TARGET_KINDS`, `DELETION_METHODS`                                                                                                                                    |
| `category.ts`                                                                   | 3        | `BASE_CATEGORIES`, `AddedCategorySchema`, `baseCategory`, `categoryOrder`, `CATEGORY_LABELS`                                                                                                                                                                                      |
| `block.ts`                                                                      | 3        | `normalizeBlockText`, `hashBlock`                                                                                                                                                                                                                                                 |
| `declaration.ts`                                                                | 3, 13    | `PolicySchema`, `DeclarationSchema`, `DeclarationDefinitionSchema`, `declarationDefinition`, `transitiveDependencies`, `DeclarationIdOf`                                                                                                                                          |
| `privacy-md.ts`                                                                 | 3        | `parsePrivacyMd`, `formatPrivacyMd`, the marker constants, `PRIVACY_MD_SYNTAX_CODES`                                                                                                                                                                                              |
| `policy-validate.ts`                                                            | 3        | `validatePolicy`, `POLICY_ISSUE_CODES`                                                                                                                                                                                                                                            |
| `policy-hash.ts`                                                                | 3        | `policyHashes`, `hashPolicy`, `hashDefinition`, `DeclarationSnapshotSchema`, `snapshotDeclarations`, `snapshotHashes`                                                                                                                                                             |
| `template.ts`                                                                   | 4        | `parseTemplate`, `renderTemplate`, `templateVariables`, `VariableValuesSchema`                                                                                                                                                                                                    |
| `render.ts`                                                                     | 4        | `renderPolicy`, `policyVariables`, `PolicyView`, `RightsSection`, `CHOICE_LABELS`                                                                                                                                                                                                 |
| `own-section.ts`                                                                | 4        | `CONSENTEDGE_SECTION`, `CONSENTEDGE_SECTION_VERSION`, `consentedgeDeclaration`, `withConsentedgeSection`                                                                                                                                                                          |
| `tiers.ts`, `policy-compare.ts`                                                 | 5        | `compareDeclarations`, `comparePolicies`, `CHANGE_CODES`, `CHANGE_NOTE_CODES`, `compareTiers`, `maxTier`, `tierAtLeast`                                                                                                                                                           |
| `policy-version.ts`                                                             | 6        | `PolicyVersionSchema`, `canTransition`, `isDueToComeIntoForce`, `isNewPolicyContent`, `nextPolicyVersionNumber`, `missingVariables`                                                                                                                                               |
| `events.ts`                                                                     | 7        | `EventSchema`, `StoredEventSchema`, `parseEvent`, `eventId`, `withEventId`, `verifyEventId`, `REQUIRED_AUTHORITY`, `hasRequiredAuthority`                                                                                                                                         |
| `proof.ts`                                                                      | 7        | `ConsentProofSchema`, `encodeTrace`, `decodeTrace`, `thinTrace`, `summarizeTrace`, `hashProof`, `landingWithinButton`, `verifyProof`, `verifyConsentProof`                                                                                                                        |
| `record-rules.ts`                                                               | 7        | `recordRefusal`, `RECORD_REFUSALS`                                                                                                                                                                                                                                                |
| `grant.ts`, `consent.ts`                                                        | 7        | `computeGrant`, `GRANT_STATES`, `isAskAgainDue`; `consentVersion`, `computeConsentState`, `refreshConsentState`, `ConsentStateSchema`, `answersOf`, `presentedFor`, `grantExpiry`, `consentExpired`, `consentAskAgain`, `DEFAULT_CONSENT_VALIDITY`, `DEFAULT_ASK_AGAIN_LEAD`      |
| `merge.ts`                                                                      | 7        | `mergeConsent`, `mergeRecord`, `mergeAnswerRecord`, `MergedAnswer`                                                                                                                                                                                                                |
| `holdings.ts`                                                                   | 7        | `HoldingSchema`, `HoldingTargetSchema`, `holdingKey`, `HoldingsDocumentSchema`, `DeletionTaskSchema`, `deletionTaskId`, `StoredDeletionTaskSchema`, `erasureProgress`                                                                                                             |
| `entitlements.ts`                                                               | 8        | `entitled`, `decideAll`, `entitledDeclarations`, `entitledAnywhere`, `canConsent`, `ENTITLEMENT_REASONS`                                                                                                                                                                          |
| `jurisdiction.ts`, `regions.generated.ts`                                       | 8        | `resolveJurisdiction`, `matchesJurisdiction`, `jurisdictionWithin`, `JurisdictionSchema`, `REGION_RULES`, `REGION_SOURCE`, `EU_COUNTRIES`, `EEA_COUNTRIES`                                                                                                                        |
| `gpc.ts`, `prompt.ts`                                                           | 8        | `gpcSignal`, `gpcRefused`; `promptDecision`                                                                                                                                                                                                                                       |
| `sync.ts`                                                                       | 9        | `subjectDigest`, `bucketOf`, `bucketDigest`, `rootDigest`, `computeSyncState`, `diffBuckets`, `diffSubjects`, `diffEvents`                                                                                                                                                        |
| `jwk.ts`, `jws.ts`, `jwks.ts`, `base64url.ts`, `auth-error.ts`, `unverified.ts` | 1, 10    | Key generation and import, `signJws`, `signJwt`, `verifyJwt`, `verifyWithJwks`, `verifyJwsWithJwks`, `fetchJwks`, `remoteJwks`, `AuthError`                                                                                                                                       |
| `tokens.ts`                                                                     | 10, 12   | Claim schemas and `sign…`/`verify…` for the app token, gate token, identity token, identity assertion, consent token, visitor cookie, party cookie, page token and consent receipt; `newVisitorSubject`, `pagePressedTooEarly`                                                    |
| `request-signing.ts`                                                            | 10       | `signRequest`, `verifySignedRequest`                                                                                                                                                                                                                                              |
| `gate.ts`                                                                       | 12       | Header, cookie and well-known names; `visitorSetCookie`, `visitorCookieMaxAge`, `clientRequestKind`, `routeAction`, `formatProcessed`, `parseProcessed`, `compareProcessed`                                                                                                       |
| `consent-page.ts`                                                               | 12       | `CONSENT_BUTTONS`, `CONSENT_BUTTON_LABELS`, `consentChoices`, `NOT_OFFERED_WARNING`                                                                                                                                                                                               |
| `enforcement.ts`                                                                | 12       | `cookieDecision`, `storageDecision`, `scriptDecision`, `hostDecision`, `expiryScope`, `removesCookie`, `computeCsp`                                                                                                                                                               |
| `findings.ts`                                                                   | 12       | `FindingSchema`, `DriftReportSchema`, `CspViolationSchema`, `parseCspReport`, `cspFinding`, `findingKey`                                                                                                                                                                          |
| `graph.ts`                                                                      | 13       | `DataGraphSchema`, `entryKey`, `isRequestEntry`, `isDataPath`, `canonicalGraph`, `hashGraph`, `reachableDeclarations`, `validateGraph`, `diffGraph`, `detectDrift`, `LockSchema`, `formatLock`, `parseLock`                                                                       |
| `route-map.ts`                                                                  | 13       | `RouteMapSchema`, `routeMap`, `declarationsForRequest`                                                                                                                                                                                                                            |
| `routes.ts`                                                                     | 11       | `ROUTES`, `APP_ROUTES`, `buildPath`                                                                                                                                                                                                                                               |
| `api/*.ts`                                                                      | 9, 11    | A schema and a type for every request, response and webhook body; `SiteSettingsSchema`, `DEFAULT_SITE_SETTINGS`, `periodsProblem`, `chosenRegionRules`, `rightsSectionOf` (`api/site.ts`); the deletion task bodies (`api/deletion.ts`); `WaitingReportSchema` (`api/waiting.ts`) |

`regions.generated.ts` is written by `scripts/generate-regions.mjs` from the pinned dev
dependency `@c15t/schema`. Its header says what is taken and what is left out; the `NOTICE` file
at the repository root carries the attribution. `test/jurisdiction.test.ts` fails when the file
is stale.

## Conventions of the package

- Schemas are named `XSchema`; the parsed type is `X`.
- `Hash` is a branded string: get one from a hashing function, from a parsed schema, or with
  `asHash`. `EventInput` is the event shape with plain strings, for building values by hand.
- The verify functions throw `AuthError` with a `code`. Everything else returns results, or
  throws `TypeError` or `RangeError` on misuse.
- Schemas of hashed objects (policy, event, proof, graph, route map, lock, deletion task) and of
  holdings are strict objects.
  Schemas of responses, webhooks and token claims are plain objects: unknown members are
  dropped, so additions are compatible.
- Error messages never repeat the value received (`withoutReceived`).
- `REQUIRED_AUTHORITY`, `recordRefusal`, `verifyConsentProof` and `verifyConsentReceipt` are
  checks the event schema does not enforce. Core's intake and the middleware call them.
- Functions take resolved state and return decisions. Nothing here keeps state, reads a clock
  (the current time is a parameter where it matters) or makes a request.

## Changing the protocol

Follow "Add a protocol field" in [CONTRIBUTING.md](../../CONTRIBUTING.md). In short:

1. Change the schema here, with tests in `test/`. A change to a hash or digest needs a new fixed
   vector, computed with a separate implementation.
2. Update PROTOCOL.md in the same commit. It is the reference for independent implementations,
   so it must say what this package does.
3. Then change core, the middleware, the SDK and the CLI. They must not redeclare anything.

## Choices

Where the model had to be made concrete, the choice is stated in PROTOCOL.md as part of the
rule. Each can still change while the protocol is at version 0; the ones marked **hash** change
IDs or digests.

| Choice                                                                                                                                       | Where |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Declarations are HTML comments with `name: value` lines; markers are whole lines                                                             | §3    |
| Lists of a declaration are sorted in the model; a required declaration without category is `necessary` **hash**                              | §3    |
| Text is normalised (NFC, `LF`, trailing spaces) before it is hashed **hash**                                                                 | §3    |
| A missing `retention` means no limit, which is longer than any limit                                                                         | §5    |
| An optional declaration needs a category that does not behave like `necessary`, and a text block                                             | §3    |
| A declaration applies only where its dependencies apply                                                                                      | §3    |
| Name patterns: `*` only; host patterns: exact or a leading `*.`; script patterns: host, host and path, or path                               | §3    |
| A script pattern's path is applied to script tags; the Content-Security-Policy is by host                                                    | §12   |
| Conditions are `{{#if jurisdiction …}}` and `{{#unless jurisdiction …}}`; they do not nest                                                   | §4    |
| Only the variables of the branches that are rendered are needed to render; all are needed to approve                                         | §4    |
| A category change is additive; widening an optional declaration is breaking, a required one additive                                         | §5    |
| One lifecycle state, `pending`, for a version that was observed or authored and awaits approval                                              | §6    |
| Every event names its app; a consent record is one event for all declarations of one act **hash**                                            | §7    |
| An offered declaration that is not granted reads `declined`, which is not a withdrawal                                                       | §7    |
| The proof of consent is kept beside the event and named by its hash **hash**                                                                 | §7    |
| The trace records the class of a key, never the key; 32 768 characters and 4096 samples at most                                              | §7    |
| The receipt is a JWS over the event ID and does not expire                                                                                   | §7    |
| A merge is one `merged` event that names the carried grants; their validity counts from the visitor's consent                                | §7    |
| A merge carries the visitor's answer with what was presented; a decline is taken over only where the account has no standing answer **hash** | §7    |
| A consent record lists everything it presented; an optional declaration is presented only with its box **hash**                              | §7    |
| Asking again for reasons of time offers the grants that are due or expired, not what was declined                                            | §8    |
| A required declaration prompts only when it has zones; it is not entitled until it was presented                                             | §8    |
| Zone patterns are name patterns for the normalised path; a final `/*` also covers the path before it                                         | §3    |
| Wider zones are breaking for an optional declaration and additive for a required one                                                         | §5    |
| A change of how deletion happens is additive; a change of its wording is editorial                                                           | §5    |
| Deletion rules name a `host` or a `store`; their text is one quoted line and no template                                                     | §3    |
| A host without a deletion rule is a manual step without instructions; a store without one is deleted by the SDK                              | §3    |
| User guidance after a withdrawal comes from the policy alone, not from the holdings                                                          | §12   |
| A page is interrupted at the entry of a zone whatever its route reaches; outside zones only for what the route needs                         | §12   |
| Leaving a zone expires nothing: a cookie outside its zone is kept from the app and stays in the browser                                      | §12   |
| Queue and scheduled entries are not checked against zones                                                                                    | §13   |
| The app says how many deletion tasks an erasure has; core completes it when it holds that many and all are done                              | §7    |
| The policy version of a side of a merge is the one it answered last: its latest consent record, or the answer a merge carried                | §7    |
| The default validity `P1Y` counts as 365 days                                                                                                | §7    |
| An unknown location, and a country with regional rules but no known region, get the fallback rule                                            | §8    |
| An unknown location is covered by `EU` and `EEA` selectors and by no country or region                                                       | §8    |
| A grant given while the GPC signal was set is not refused by the signal                                                                      | §8    |
| A new policy version asks again, also when every grant still stands                                                                          | §8    |
| The visitor cookie lasts for the validity, counted from the last answer; the party cookie one hour                                           | §12   |
| An API request is told from a page by `Sec-Fetch-Mode`, then by `Accept`                                                                     | §12   |
| `consent_required` is status 403; `declaration_not_offered` is status 503                                                                    | §12   |
| An inline script is allowed unless it names a declaration with `data-consentedge-declaration`                                                | §12   |
| A node carries every label of the nodes that lead into it; a breaking difference needs a breaking change                                     | §13   |
| A route pattern has literal segments, `:name` and a final `*`; the most specific route wins                                                  | §13   |
| A raised revision is a new revision whatever else changed; alone it is a note, not an error                                                  | §5    |
| Queue and scheduled handlers are entries, named by where they are given to the SDK; only request entries are routes                          | §13   |
| An entry names in `runs` the steps and outputs no input of it leads to; a route reaches their declarations too                               | §13   |
| An entry without inputs and without `runs` is no data path: its difference concerns no node and is never drift                               | §13   |

## Tests

Vitest in Node. The fixed vectors are in `test/conventions.test.ts`, `test/sync.test.ts`,
`test/privacy-md.test.ts`, `test/events.test.ts` and `test/proof.test.ts`. `test/fixtures.ts`
holds the example `PRIVACY.md` of PROTOCOL.md §3 and builds the records the other files share.
`test/merge.test.ts` goes through every pair of states of the two sides of an identity merge.
`test/answers.test.ts` covers the two periods, what was presented and the answer a merge
carries; `test/zones.test.ts` zones from the pattern to the middleware's decisions;
`test/deletion.test.ts` deletion rules, holdings, deletion tasks and waiting records.
