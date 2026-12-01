# The consentedge protocol, version 0

This is the protocol as `@consentedge/schema` implements it and as core, the middleware, the SDK
and the CLI speak it. It is written so that an independent implementation can interoperate. Where
this text and the schema package differ, the schema package (`packages/schema/src`) is right and
this text has a bug.

Version 0 is unstable: anything here may change without notice. Changes that alter IDs or digests
are marked **hash**.

Comments in the code cite this document as "protocol §N", and the glossary at its end as
"glossary".

| §   | Topic                                                            | Source in `packages/schema/src`                                                                                  |
| --- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1   | [Conventions](#1-conventions)                                    | `version.ts`, `canonical.ts`, `hash.ts`, `time.ts`, `problem.ts`                                                 |
| 2   | [Identifiers](#2-identifiers)                                    | `identifiers.ts`, `locale.ts`                                                                                    |
| 3   | [The policy: `PRIVACY.md`](#3-the-policy-privacymd)              | `privacy-md.ts`, `declaration.ts`, `patterns.ts`, `zones.ts`, `deletion.ts`, `category.ts`, `policy-validate.ts` |
| 4   | [Templates and rendering](#4-templates-and-rendering)            | `template.ts`, `render.ts`, `own-section.ts`                                                                     |
| 5   | [Comparing policies](#5-comparing-policies)                      | `policy-compare.ts`, `tiers.ts`                                                                                  |
| 6   | [Policy versions](#6-policy-versions)                            | `policy-version.ts`, `api/policy.ts`                                                                             |
| 7   | [Consent records](#7-consent-records)                            | `events.ts`, `proof.ts`, `grant.ts`, `consent.ts`, `merge.ts`, `record-rules.ts`, `holdings.ts`                  |
| 8   | [Entitlements](#8-entitlements)                                  | `entitlements.ts`, `jurisdiction.ts`, `gpc.ts`, `prompt.ts`, `regions.generated.ts`                              |
| 9   | [Synchronisation](#9-synchronisation)                            | `sync.ts`, `api/events.ts`, `api/sync.ts`                                                                        |
| 10  | [Authentication](#10-authentication)                             | `tokens.ts`, `request-signing.ts`, `jws.ts`, `jwks.ts`                                                           |
| 11  | [Endpoints and webhooks](#11-endpoints-and-webhooks)             | `routes.ts`, `api/*.ts`                                                                                          |
| 12  | [The middleware](#12-the-middleware)                             | `gate.ts`, `enforcement.ts`, `findings.ts`, `consent-page.ts`                                                    |
| 13  | [Data paths and the route map](#13-data-paths-and-the-route-map) | `graph.ts`, `route-map.ts`, `request-path.ts`, `zones.ts`                                                        |
| 14  | [Versioning](#14-versioning)                                     | `version.ts`                                                                                                     |
|     | [Glossary](#glossary), [Test vectors](#test-vectors)             |                                                                                                                  |

The parties:

| Party          | What it is                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------ |
| **App**        | A site or product. It owns its policy and serves it as `PRIVACY.md`. It keeps a copy of its parties' records |
| **Middleware** | A Worker on the site's routes, in front of the app. It serves the consent page and enforces consent          |
| **Core**       | One Worker per deployment. It holds the records, the policy versions and the dashboards                      |
| **CI**         | The static analysis in the app's repository. It talks to nobody: nothing connects a repository to core       |

## 1. Conventions

**Transport.** HTTPS, JSON bodies in UTF-8.

**Version header.** Every request to core and every response of core carries
`Consentedge-Protocol: 0`. Core requires it on requests under `/v1/`; elsewhere (key set,
dashboards) it may be absent, but any value other than `0` is refused with
`unsupported_protocol_version`.

**Errors** are `application/problem+json` (RFC 9457). `type` is
`urn:consentedge:problem:<code>`:

| Code                           | Status | Meaning                                                                |
| ------------------------------ | ------ | ---------------------------------------------------------------------- |
| `invalid_request`              | 400    | Malformed request                                                      |
| `unsupported_protocol_version` | 400    | Version header missing or not `0`                                      |
| `unauthorized`                 | 401    | No acceptable token                                                    |
| `forbidden`                    | 403    | Authenticated, not permitted                                           |
| `consent_required`             | 403    | The middleware refuses an API request for lack of consent (§12)        |
| `not_found`                    | 404    |                                                                        |
| `conflict`                     | 409    |                                                                        |
| `invalid_transition`           | 409    | Lifecycle move not allowed (§6)                                        |
| `invalid_event`                | 422    | A malformed event (§7)                                                 |
| `invalid_policy`               | 422    | Policy content refused (§6)                                            |
| `invalid_proof`                | 422    | A proof of consent or its receipt does not verify (§7)                 |
| `rate_limited`                 | 429    |                                                                        |
| `internal`                     | 500    |                                                                        |
| `declaration_not_offered`      | 503    | No approved policy version offers a permission the request needs (§12) |

Problems may carry extension members: `code` (a finer reason), `issues` (for validation errors)
and others named with each use. An error names where a value was wrong and what was expected,
never the value received.

**Timestamps** are RFC 3339 in UTC with exactly three fractional digits and the suffix `Z`:
`2026-11-28T17:00:00.000Z`. Other forms of the same instant are rejected, so string order equals
time order. **hash**

**Hashes** are SHA-256, written `sha256:` followed by 64 lowercase hex digits (71 ASCII
characters). Strings are hashed as UTF-8.

**Canonical form.** Objects are hashed in their RFC 8785 (JCS) form. Input is limited to plain
objects, arrays, strings, finite numbers, booleans and `null`; a member whose value is
`undefined` is left out; lone surrogates are an error.

**Strictness.** Policies, events, proofs of consent, holdings, deletion tasks, the graph and the
route map reject unknown members, so the hashed content is exactly what the schema knows. A new optional member needs a
release of the schema package first (§14).

**Signatures** are JWS compact serialisations with `alg: EdDSA` (Ed25519). Core and each app
publish their public keys as a JWKS at `/.well-known/jwks.json`; the middleware publishes its
keys on the site (§12). `kid` defaults to the RFC 7638 thumbprint. RS256 is accepted only for
tokens of external issuers (the admin sign-in). A key set is read up to 64 KiB and 32 keys and
reduced to its public members.

**No personal data beyond the ID.** No record, proof, finding or report carries an IP address, a
user agent or free text. Paths are kept without query strings.

## 2. Identifiers

| Thing          | Form                                  | Rule                                                                         |
| -------------- | ------------------------------------- | ---------------------------------------------------------------------------- |
| App slug       | `example`                             | 1 to 64 of `a-z 0-9 -`, not starting or ending with `-`                      |
| Subject        | `device:<id>`                         | `<id>`: 1 to 128 of `A-Z a-z 0-9 . _ ~ -`                                    |
|                | `person:<app>/<id>`, `org:<app>/<id>` | The kind of an `org:` subject is called `organisation`                       |
| Declaration ID | `performance-tracking`                | The app slug rule. Local to one app's policy. `consentedge` is reserved (§4) |
| Category ID    | `measurement`, `performance`          | The app slug rule (§3)                                                       |
| Data item      | `contact.email`                       | Segments of `[a-z][a-z0-9_]*` joined by `.`, at most 128 characters          |
| Variable name  | `contact.name`                        | Like a data item (§4). `else` is not a name                                  |
| Locale         | `de`, `en-GB`                         | `[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}`                                         |
| Region         | `DE`, `US-CA`                         | `[A-Z]{2}(-[A-Z0-9]{1,3})?`                                                  |
| Request        | `req_8f3a`                            | 1 to 64 of `A-Z a-z 0-9 _ -`                                                 |

A **party** is a person or an organisation, named by the app's opaque ID, or an anonymous
visitor. In records a party is called a subject.

- An organisation is a party with authorised members acting for it. A request concerns one
  party. There is no second, "organisation" party beside a person.
- An anonymous visitor is a `device` subject: `device:` and 128 random bits in base64url, made
  by the middleware when the visitor first makes a choice (§12). It is derived from nothing.
- The subject character set excludes `@`, so an email address is not a valid ID.
- Device subjects carry no app. Every event names its app (§7).

In URL paths identifiers are percent-encoded (`person%3Aexample%2F8841`).

## 3. The policy: `PRIVACY.md`

An app's policy is one Markdown file. The app serves it (§12); nothing else publishes it. A site
without the SDK has its policy written in the admin dashboard, in the same format.

The file renders as normal Markdown anywhere: everything consentedge reads is in HTML comments.
A **declaration** is the unit of consent. Its definition is in a comment; the text between that
comment and the end marker is the block the user reads and consents to.

### Syntax

The file is read line by line. Lines end with `LF`, `CR LF` or `CR`. A byte order mark at the
start is ignored. The file has at most 1 000 000 characters.

A **marker** is a whole line, with no leading whitespace; trailing spaces and tabs are ignored.
Markers are recognised wherever they stand, also inside a Markdown code block.

| Marker line                         | Meaning                                              |
| ----------------------------------- | ---------------------------------------------------- |
| `<!-- consentedge:policy`           | Opens the header comment. Once, before anything else |
| `<!-- consentedge:declaration`      | Opens the comment of a declaration                   |
| `-->`                               | Closes a header or declaration comment               |
| `<!-- /consentedge:declaration -->` | Ends the text block of a declaration                 |

Inside a comment each line is `name: value`. Names are lowercase with `-`. Empty lines and lines
starting with `#` are ignored. A line may not contain `<!--` or `-->`. Any other line that starts
with `<!-- consentedge:` or `<!-- /consentedge:` is an error. Other HTML comments are text.

Everything outside the comments and blocks is the policy's free text. Declarations do not nest.

**Header attributes**

| Name       | Value                                                 | Needed              |
| ---------- | ----------------------------------------------------- | ------------------- |
| `app`      | The app slug                                          | yes                 |
| `locale`   | The locale of the text                                | yes                 |
| `category` | `<id> = <base category>`, then optionally `"<label>"` | no; may be repeated |

**Declaration attributes**

| Name           | Value                                                                                                  | Needed, default                      |
| -------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| `id`           | Declaration ID                                                                                         | yes                                  |
| `revision`     | Whole number from 1. Raised by a breaking change (§5)                                                  | no; `1`                              |
| `optional`     | `true` or `false`. Optional means: needs consent                                                       | yes                                  |
| `owner`        | `person`, `organisation` or `public`. Data has exactly one owner                                       | yes                                  |
| `category`     | Category ID                                                                                            | when optional; otherwise `necessary` |
| `jurisdiction` | List of jurisdiction selectors: where the declaration applies                                          | no; everywhere                       |
| `depends-on`   | List of declaration IDs                                                                                | no                                   |
| `data`         | `<data item> = <operation>, …`. One line per item                                                      | no                                   |
| `recipients`   | List of names: `[a-z0-9][a-z0-9._-]*`, at most 128 characters                                          | no                                   |
| `hosts`        | List of host patterns: outbound hosts                                                                  | no                                   |
| `scripts`      | List of script patterns: script sources                                                                | no                                   |
| `retention`    | ISO 8601 duration with whole components, e.g. `P90D`. Absent: no limit                                 | no                                   |
| `cookies`      | List of name patterns for cookie names                                                                 | no                                   |
| `storage`      | List of name patterns for local-storage keys                                                           | no                                   |
| `zones`        | List of zone patterns: the paths on which the declaration is active                                    | no; the whole site                   |
| `deletion`     | `<host \| store> <pattern> = <manual \| user> "<text>" <link>`. One line per target ("Deletion" below) | no                                   |

Lists are separated by commas; spaces around entries are ignored. A list attribute may be
repeated; the entries add up. An entry may not appear twice. Every other attribute appears at
most once. Operations are `collect`, `store`, `use`, `share`.

### Example

```markdown
<!-- consentedge:policy
app: example
locale: en
category: performance = measurement "Performance"
-->

# Privacy policy

Example Ltd runs this site. Questions go to {{contact.name}} at {{contact.email}}.

<!-- consentedge:declaration
id: account
revision: 1
optional: false
owner: person
data: account.email = collect, store, use
retention: P2Y
cookies: session
-->

## Your account

We keep your email address to sign you in.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
id: performance-tracking
revision: 2
optional: true
owner: person
category: performance
jurisdiction: EU, US-CA
depends-on: account
data: usage.page_views = collect, use
recipients: example-analytics
hosts: *.analytics.example
scripts: cdn.analytics.example/tag/*.js
retention: P90D
cookies: _perf_*
storage: perf.*
deletion: host *.analytics.example = user "Sign in at Example Analytics and delete your visitor profile." https://privacy.analytics.example/delete
-->

## Performance measurement

We measure which pages are used.

{{#if jurisdiction US-CA}}
California residents can also opt out of the sale of this data.
{{/if}}

<!-- /consentedge:declaration -->
```

### The parsed model

`parsePrivacyMd` returns the policy, or every error with its line. The model:

```
Policy = { v: 0, app, locale,
           categories: [{ id, base, label? }],              the added categories, in file order
           body: [{ text } | { declaration: id }, …],        in document order
           declarations: [Declaration, …] }                  in document order
Declaration = { id, revision, optional, owner, category,
                jurisdiction, dependsOn, data: { item: [operation] },
                recipients, hosts, scripts, retention?, cookies, storage,
                zones,
                deletion: [{ kind, pattern, how, text, link? }],
                text }
```

- Every list of a declaration is sorted ascending by code unit, and so are the operations of
  each data item. `deletion` is sorted by `kind`, then `pattern`. `category`, `zones` and
  `deletion` are always present. **hash**
- A run of free text becomes one `{ text }` part; a run that is empty after normalisation is
  dropped.
- `formatPrivacyMd` writes a policy back as a file. Parsing the result gives the same policy.

**Text normalisation**, applied to every text before it is hashed, stored or rendered, in this
order: Unicode NFC; `CR LF` and lone `CR` become `LF`; spaces and tabs before each `LF` and at
the end are removed; all `LF` at the start and at the end are removed. **hash**

### Categories

A category groups declarations on user-facing pages and says how a declaration behaves for
regional rules and Global Privacy Control (§8).

- The base set is `necessary`, `functionality`, `experience`, `measurement`, `marketing`.
- A policy may add categories in its header. An added category names the base category it
  behaves like, and optionally the label it is shown under.
- Categories are shown in the order of the base set, each base category followed by the added
  ones that behave like it.

### Patterns

**Name patterns** (cookie names, storage keys) are simple globs.

| Rule        | Detail                                                                                  |
| ----------- | --------------------------------------------------------------------------------------- |
| Characters  | 1 to 128 printable ASCII characters (U+0021 to U+007E) other than `,`                   |
| Wildcard    | `*` matches any sequence of UTF-16 code units, also the empty one                       |
| Shape       | Two `*` never stand next to each other. At least one character is not `*`               |
| Matching    | The whole name must match. Comparison is by code unit: case matters, nothing is decoded |
| Specificity | The number of characters that are not `*`                                               |

**Host patterns** (outbound hosts) are exact or leading-wildcard.

| Rule        | Detail                                                                                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exact       | A lowercase DNS name: labels of `a-z 0-9 -` (1 to 63, not starting or ending with `-`), at most 253 characters                                                    |
| Wildcard    | `*.` followed by such a name. No `*` anywhere else                                                                                                                |
| Not         | No scheme, port, path or IP address                                                                                                                               |
| Host        | Before matching a host is lower-cased and loses its port and one final dot. An IP address matches nothing                                                         |
| Matching    | An exact pattern matches the equal host only. `*.example.com` matches every subdomain at any depth (`a.example.com`, `a.b.example.com`), not `example.com` itself |
| Specificity | Exact patterns before wildcard patterns; then the longer name                                                                                                     |

**Script patterns** (script sources) have three forms.

| Form                            | Matches                                                      |
| ------------------------------- | ------------------------------------------------------------ |
| `<host pattern>`                | Every script of a matching host other than the page's origin |
| `<host pattern>/<path pattern>` | The scripts of such a host whose path matches                |
| `/<path pattern>`               | The scripts of the page's own origin whose path matches      |

The path pattern, with its leading `/`, is a name pattern matched against the whole path of the
script's URL; `*` also matches `/`. It has no `?` and no `#`: query and fragment are not looked
at. A script whose URL is not `http:` or `https:` matches nothing.

**Zone patterns** (paths of the site) say where a declaration is active.

| Rule       | Detail                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------ |
| Shape      | A name pattern that starts with `/`                                                                                |
| Characters | Those of a normalised path (§13): letters, digits, `. _ ~ ! $ & ' ( ) + ; = @ - %`, `/`, and `*`                   |
| Path       | A request's path is normalised (`normalizeRequestPath`, §13) and loses one final `/`, except the root (`zonePath`) |
| Matching   | The whole path must match. `*` also matches `/`                                                                    |
| Final `/*` | A pattern that ends with `/*` also matches the path before it: `/portal/*` covers `/portal` and all below          |

A character outside that set is written as its percent escape, as the normalised path has it. A
path that does not normalise matches no zone.

**Jurisdiction selectors** say where a declaration applies (§8): `EU`, `EEA`, a country
(`DE`, ISO 3166-1 alpha-2) or a region (`US-CA`, ISO 3166-2). `UK` is refused; the code is `GB`.

### Zones

A declaration can name **zones**: the paths of the site on which it is active. Without zones it
is active on the whole site. `isActiveAt(declaration, path)` says whether it is active on a
path; `activeDeclarations` filters a list. Where no path is given the question is about the site
as a whole, and every declaration is active.

Zones change four things, each described where it belongs:

- A declaration is entitled only on a path inside its zones (§8). So its code does not run, and
  its cookies, storage keys, scripts and hosts are not permitted, outside them (§12).
- The party is asked for a declaration only where it is active (§8, "Prompting").
- A **required** declaration can have zones too: it is then required for using that part of the
  site, not the rest. It is presented when the party enters the zone and counts once it was
  presented (§8).
- A route that can reach a declaration must lie inside its zones (§13).

### Deletion

Stores the SDK controls are deleted by the SDK. For every other place the data of a declaration
goes, a `deletion` line says how deletion happens:

```
deletion: host *.analytics.example = user "Sign in and delete your profile." https://privacy.analytics.example/delete
deletion: host api.crm.example = manual "Delete the contact in the CRM by its reference."
deletion: store legacy-* = manual "Ask operations to purge the archive row."
```

| Part    | Value                                                                                                             |
| ------- | ----------------------------------------------------------------------------------------------------------------- |
| Kind    | `host`: an outbound host. `store`: a store the app writes to (a table, a KV namespace, a bucket, a queue)         |
| Pattern | For `host` a host pattern; for `store` a name pattern for the store's name                                        |
| Method  | `manual`: a step for the privacy contact; the text is the instructions. `user`: the user does it; the text guides |
| Text    | In double quotes: one line of 1 to 2000 characters, without `"`, without control characters and without `{{`      |
| Link    | Only for `user`, optional: an `https:` URL of at most 2048 characters, without spaces and without credentials     |

A declaration has at most one rule per kind and pattern. The text is not a template: no variable
is filled in it. `parseDeletionRule` and `formatDeletionRule` read and write the value of a
line.

`deletionFor(declaration, { kind, name })` decides how the data at one target is deleted:

1. Of the rules of the target's kind whose pattern matches its name, the most specific decides.
2. A store no rule matches is `automatic`: the SDK deletes there itself.
3. A host no rule matches is `manual`, without instructions. The SDK cannot delete at another
   party, so the privacy contact gets a task rather than nothing.

What follows from the decision is in §7, "Holdings and deletion".

### Rules

`validatePolicy` checks them; `parsePrivacyMd` reports them with lines.

| Code                                  | Rule                                                                                           |
| ------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `duplicate_declaration`               | Declaration IDs are unique                                                                     |
| `reserved_declaration`                | No declaration has the ID `consentedge`                                                        |
| `unknown_dependency`                  | `depends-on` names declarations of the policy                                                  |
| `self_dependency`, `dependency_cycle` | Dependencies are acyclic                                                                       |
| `required_depends_on_optional`        | A required declaration does not depend on an optional one                                      |
| `dependency_owner_mismatch`           | Optional declarations that depend on each other have the same owner                            |
| `dependency_jurisdiction`             | A declaration applies only where the declarations it depends on apply                          |
| `dependency_zone`                     | A declaration is active only on paths where the declarations it depends on are (`zonesWithin`) |
| `deletion_host_not_declared`          | A deletion rule for a host names a host that `hosts` covers                                    |
| `public_optional`                     | A declaration about public data is not optional: nobody could consent to it                    |
| `optional_without_text`               | An optional declaration has a text block                                                       |
| `unknown_category`                    | A category is a base category or added by the policy                                           |
| `reserved_category`                   | An added category does not take the ID of a base category                                      |
| `optional_necessary`                  | An optional declaration is not in a category that behaves like `necessary`                     |
| `invalid_template`                    | Every tag of the template language is well-formed (§4)                                         |
| `body_*`, `declaration_not_in_body`   | Each declaration has exactly one place in the body                                             |

Syntax errors have their own codes: `too_long`, `missing_header`, `header_not_first`,
`duplicate_header`, `unterminated_comment`, `unterminated_declaration`, `nested_marker`,
`unexpected_end_marker`, `unknown_marker`, `invalid_line`, `unknown_attribute`,
`duplicate_attribute`, `missing_attribute`, `invalid_value`.

### Hashes

| Hash            | Input **hash**                                                                                       |
| --------------- | ---------------------------------------------------------------------------------------------------- |
| Block hash      | SHA-256 over the UTF-8 bytes of the normalised text of a declaration's block, or of a free-text part |
| Definition hash | The canonical hash of the declaration without `text`: the members above, lists sorted                |
| Root            | The canonical hash of the object below                                                               |

```
{ "v": 0, "app": …, "locale": …,
  "categories": { <id>: { "base": …, "label": … (if any) }, … },
  "body": [ { "text": <block hash> } | { "declaration": <id> }, … ],      in document order
  "declarations": { <id>: { "definition": <hash>, "block": <hash> }, … } }
```

The definition covers `zones` and `deletion`, with the texts and links of the rules. Texts are
hashed as written: variables are not filled and conditions are not decided. The root changes
with any change to a text, a definition, an added category, the order of the parts, the
app or the locale. It does not change with formatting of the comments.

A **declaration snapshot** is the canonical definition with `block`, the block hash. Lock files
and policy versions keep snapshots, not texts.

## 4. Templates and rendering

### Template language

Policy text may contain tags.

| Tag                                                          | Meaning                                                                                 |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `{{name.path}}`                                              | A variable. Spaces and tabs inside the braces are ignored                               |
| `{{#if jurisdiction A, B}}` … `{{else}}` … `{{/if}}`         | The first part where a selector covers the visitor's jurisdiction, the second elsewhere |
| `{{#unless jurisdiction A, B}}` … `{{else}}` … `{{/unless}}` | The reverse                                                                             |
| `\{{`                                                        | A literal `{{`                                                                          |

- Selectors are separated by commas, spaces or tabs. `{{else}}` is optional. Conditions do not
  nest. This is localisation, not translation: the text says what applies to this visitor.
- A condition tag that stands alone on its line takes the line with it. Where a condition was
  decided, runs of more than one empty line are reduced to one.
- Any other `{{` is malformed. A policy with a malformed tag is invalid (`invalid_template`).

**Variables are filled only by consentedge**, from deployment settings, when an approved version
is served. The values are part of what is approved (§6). The CLI does not resolve variables, and
contact details are never in the repository.

- A value has at most 2000 characters and no control characters other than `LF`.
- Filling is one pass: a value is inserted as it is and not scanned again.
- `policyVariables` lists the variables a policy uses, in every branch.
- A variable without a value is never rendered empty. `renderTemplate` leaves it as written and
  lists it; `renderPolicy` renders nothing and returns the missing names.

### `renderPolicy`

`renderPolicy(policy, { variables, jurisdiction, party?, rights?, only? })` returns the served
Markdown and a structured view. It makes no HTML.

- Every text is rendered for the jurisdiction. Only variables of kept branches are needed.
- A declaration whose jurisdiction does not cover the visitor's is left out. With `only`, a list
  of declaration IDs, every declaration that is not listed is left out too; the free text stays.
  This is how the consent page of a zone shows only what it presents (§12).
- With `party`, each optional block is followed by `**Your choice:** <state>`, in German for a
  `de` locale and in English otherwise. A declaration that Global Privacy Control refuses says
  so.
- The Markdown is the parts in document order, separated by one empty line, ending with one
  `LF`. It has no consentedge comments.
- The view has `parts` (text, declaration, rights, in document order) and `categories`: the
  declarations that apply in the jurisdiction, grouped by category, each with `id`, `revision`,
  `optional`, `owner`, `category`, `dependsOn`, `zones`, its rendered `markdown`, its `choice`
  and `gpcRefused`. A category has `id`, `base` and a `label`.

Values are inserted as they are. Whoever turns the Markdown into HTML treats it as untrusted.

**Rights section.** `rights` is a function from the jurisdiction and the policy's locale to the
Markdown of a section that states the rights people have there, or `null`. It is rendered after
the policy's own parts and before consentedge's own section. The schema package ships no such
texts.

A deployment's rights sections are a setting, not part of a policy version. So their variables
are not among the values a version is approved with: a name only a rights section uses is filled
with the deployment's value as it is now (`rightsVariablesOf`, `renderVariables`); a name the
version was approved with keeps its approved value. Core does not save a rights section that
names a variable the deployment has no value for (`invalid_request`, code `missing_variables`).

### consentedge's own section

consentedge adds one section to every policy it serves: `withConsentedgeSection(policy)` appends
a required declaration with the reserved ID `consentedge`.

| Member     | Value                                                                                         |
| ---------- | --------------------------------------------------------------------------------------------- |
| `revision` | `CONSENTEDGE_SECTION_VERSION`, now `3`. Raised with any change to the text or the declaration |
| `category` | `necessary`; applies everywhere                                                               |
| `data`     | `consent.party_id`, `consent.records`, `consent.interaction_trace`, `consent.identity_link`   |
| `cookies`  | The six exact names of the middleware's cookies (§12, "Names")                                |
| `text`     | A constant text, in German for `de` locales and in English otherwise, without variables       |

The text covers the opaque IDs, the consent records, the proof of consent (the interaction on
the consent page, kept as proof, with no IP address and no user agent) and identity merge: that
permissions are carried over, and that what was declined stays declined. The
policy that is hashed and versioned is the one without this section; a policy version records
the section version it is served with.

## 5. Comparing policies

`compareDeclarations` compares the snapshots of two policies and classifies the change of each
declaration. `comparePolicies` adds the free text. A change is `unchanged` or has a **tier**:
`editorial`, `additive`, `breaking`. The tier of a policy change is the heaviest tier of its
reasons.

| Change to a declaration                                                                                                                                       | Tier                                       | Code                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text of the block                                                                                                                                             | editorial                                  | `text_changed`                                                                                                                                                         |
| Something removed: a recipient, host, script, pattern, data item, operation; shorter retention; narrower jurisdiction; narrower zones; required made optional | editorial                                  | `declaration_narrowed`                                                                                                                                                 |
| Dependencies; retention written differently; the same zones written differently                                                                               | editorial                                  | `declaration_detail_changed`                                                                                                                                           |
| The text or the link of a deletion rule                                                                                                                       | editorial                                  | `deletion_text_changed`                                                                                                                                                |
| The declaration is gone                                                                                                                                       | editorial                                  | `declaration_removed`                                                                                                                                                  |
| A recipient, host, script pattern, data item, operation, cookie or storage pattern added; wider jurisdiction                                                  | additive if required, breaking if optional | `recipient_added`, `host_added`, `script_pattern_added`, `data_item_added`, `operation_added`, `cookie_pattern_added`, `storage_pattern_added`, `jurisdiction_widened` |
| Wider zones: a path on which the declaration becomes active, also by dropping all zones                                                                       | additive if required, breaking if optional | `zone_widened`                                                                                                                                                         |
| A new declaration                                                                                                                                             | additive                                   | `declaration_added`                                                                                                                                                    |
| A deletion rule added or removed, or its method changed                                                                                                       | additive                                   | `deletion_changed`                                                                                                                                                     |
| Another category, or an added category that now behaves like another base                                                                                     | additive                                   | `category_changed`                                                                                                                                                     |
| Owner changed; optional made required; retention lengthened or its limit removed                                                                              | breaking                                   | `owner_changed`, `optional_made_required`, `retention_lengthened`                                                                                                      |
| Revision raised                                                                                                                                               | breaking                                   | `revision_raised`                                                                                                                                                      |
| A declaration that was in force before comes back                                                                                                             | breaking                                   | `declaration_readded`                                                                                                                                                  |

Free text outside the blocks, the order of the parts, the locale and labels are editorial.

**A zone change is a change of the declaration.** Zones are compared as sets of paths
(`zonesWithin`), not as strings. Wider zones widen what the party consented to, like a wider
jurisdiction: the consent was given for the declaration as it was active then. A change of how
deletion happens is something the parties are told (additive); it does not ask them again.

**Revision rules.** A violation is an error; a version with errors is not approved.

| Code                         | Rule                                                             |
| ---------------------------- | ---------------------------------------------------------------- |
| `breaking_without_revision`  | A breaking change raises the declaration's revision              |
| `revision_decreased`         | A revision never decreases                                       |
| `revision_not_above_history` | A declaration that comes back starts above every revision it had |
| `app_mismatch`               | Both policies belong to the same app                             |

**A raised revision is a new revision, whatever else changed.** The repository raises a
revision when a data path changed (§13). Core cannot see the data paths, so it does not ask why
a revision went up: `revision_raised` is a breaking change by itself, and the parties are asked
again for that declaration. Where nothing in the declaration itself is breaking, the result
carries a note, `{ code: "revision_raised_without_breaking_change", declaration, message }`, in
`notes`. A note is shown to the privacy contact and does not stand in the way of approval.

The result also lists `askAgain`: the optional declarations whose change is breaking. Grants for
them read `outdated` (§7).

## 6. Policy versions

Core keeps every content of an app's policy it has seen. Nothing is ever discarded.

- A version is created when the middleware reports a `PRIVACY.md` (`source: "served"`) or an
  administrator writes one (`source: "authored"`), and the content's root differs from the root
  of the app's latest version. Content that comes back after something else is a new version.
  A version is also created when a variable value changes ("A change of values" below).
- Core gives it the next number: 1, 2, 3, … per app.
- Core compares it with the version in force (§5) and records the tier.

```
PolicyVersion = { v: 0, app, number, source: "served" | "authored", locale,
                  root,                       the root hash, without consentedge's own section
                  categories,                 the added categories
                  declarations: [snapshot],   sorted by ID
                  ownSection,                 the version of consentedge's own section
                  variables: { name: value } | null,    the values approved with it
                  state, tier, comparedWith: number | null,
                  createdAt, approvedAt | null, effectiveAt | null }
```

The text is kept beside the version (`PolicyVersionRecord = { version, content }`).

**Lifecycle**

| From             | To           | When                                                                       |
| ---------------- | ------------ | -------------------------------------------------------------------------- |
| `pending`        | `approved`   | The privacy contact approves it, with a value for every variable it uses   |
| `pending`        | `rejected`   | The privacy contact rejects it                                             |
| `approved`       | `rejected`   | The privacy contact takes the approval back before the version is in force |
| `approved`       | `in_force`   | `effectiveAt` has come                                                     |
| any of the three | `superseded` | A later version takes its place                                            |

A version starts as `pending`: observed or authored, and waiting. `rejected` and `superseded`
are final. Until a new version is in force, the previous one stays in force and the app keeps
working with existing permissions (§12).

**One source.** The policy of a site is served by its app or authored in core, not both. The
first version decides. Content of the other source is refused with `conflict`, code
`policy_source_mismatch`: an authored text never replaces what an app with the SDK serves.

**A change of values.** The values a version was approved with are part of the version. When
the settings (the deployment's, or the app's own, which override them) give a variable another
value than the version in force, or the approved version that waits for its date, was approved
with, core makes a new `pending` version of the same text and source: the same root, the next
number. The privacy contact approves it with the new values, and it comes into force like any
version. Until then the version in force is served with the values it was approved with. So a
contact changes in the dashboard and the app does not redeploy. No such version is made while
the newest version still waits for a decision: that one will be approved with the values of
then. The same text observed again afterwards is `known`.

## 7. Consent records

Records are **events**: immutable, strict, identified by the hash of their canonical content.

### Events

Common members:

| Member               | Value                                                                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `v`                  | `0`                                                                                                                           |
| `type`               | One of the six below                                                                                                          |
| `app`                | The app slug. Person and organisation IDs in `subject` and `actor` belong to it                                               |
| `subject`            | The party                                                                                                                     |
| `actor`, `authority` | The person who acted and the scopes held (`consent.manage`, `data.request`). Only together. Absent for a device               |
| `occurredAt`         | Timestamp                                                                                                                     |
| `origin`             | Who recorded it: `app`, `core` or `gate` (the middleware)                                                                     |
| `context`            | Optional: `{ locale?, region?, gpc? }`. The locale served, the place resolved, and whether the request carried the GPC signal |

| `type`              | Further members                                                     |
| ------------------- | ------------------------------------------------------------------- |
| `consent`           | `version`, `policy`, `offered`, `granted`, `presented`, `proof`     |
| `withdrawn`         | `declarations`: the declaration IDs withdrawn, sorted, at least one |
| `merged`            | `from` (a device subject), `carried`; optional `answered`           |
| `request_export`    | `request`, `deadline`                                               |
| `request_erasure`   | `request`, `deadline`; optional `declaration`                       |
| `request_completed` | `request`                                                           |

A **`consent`** is one act on a page that asks:

| Member      | Value                                                                                                                                                                                                             |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`   | The number of the policy version the party saw                                                                                                                                                                    |
| `policy`    | Its root hash                                                                                                                                                                                                     |
| `offered`   | `{ <declaration ID>: { revision, block } }`: every optional declaration the page offered, with its revision and the hash of its text block. At most 256. Empty when the page presented only required declarations |
| `granted`   | The offered declarations the party allowed, sorted. An offered declaration that is not granted is declined                                                                                                        |
| `presented` | Every declaration the page presented, required ones included, sorted. At least one, at most 256, and every offered one                                                                                            |
| `proof`     | The hash of the proof of consent                                                                                                                                                                                  |

The record does not hold the text. The cached policy versions supply it.

`presented` is what makes "not asked twice" hold per declaration: a declaration that a record
of the party presented for a policy version is not presented to it again for that version
("Presented" below). An optional declaration is presented only with its box: it is in `offered`.
A required declaration is presented without a box and is never in `offered`. **hash**

A **`withdrawn`** is its own record. A **`merged`** is recorded for a person:

| Member     | Value                                                                                                                                                              |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `from`     | The anonymous visitor: a device subject                                                                                                                            |
| `carried`  | `{ <declaration ID>: { revision, version, policy, block, consent, givenAt } }`: the grants taken over from the visitor, with the ID and time of its consent record |
| `answered` | `{ version, policy, at, presented, declined }`: the visitor's answer. Absent when the visitor never answered                                                       |

In `answered`, `version` and `policy` are the policy version the visitor answered last and its
root hash, `at` is when, `presented` every declaration the visitor was presented with for that
version (sorted), and `declined` the declarations of `presented` that the account takes over as
declined (sorted). A declaration is not both carried and declined ("Identity merge" below).

**Event ID.** The canonical hash of the event without `id`. **hash**

**Authority.** An actor needs `consent.manage` for `consent`, `withdrawn` and `merged`, and
`data.request` for `request_export` and `request_erasure`. Authority is the app's assertion.

**Who may record what** (`recordRefusal`):

| Refusal                 | Rule                                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `origin_not_allowed`    | `consent` and `merged` have the origin `gate` or `core`. An app cannot record consent                                  |
| `not_the_data_subject`  | `consent` and `merged` for a person need that person as the actor. An organisation never consents for a private person |
| `actor_required`        | `consent` for an organisation needs an actor: a representative                                                         |
| `unknown_declaration`   | The declarations named, also in `presented`, are in the policy version                                                 |
| `not_optional`          | The declarations offered or withdrawn are optional                                                                     |
| `presented_not_offered` | An optional declaration a `consent` presented is offered: it is never shown without its box                            |
| `wrong_party_kind`      | The subject's kind can consent for the declaration's owner (§8)                                                        |

### Proof of consent

The proof is the act of consenting, recorded by the page that asked. It is kept **beside** the
record, and the record names it by its hash.

Why beside:

- A trace can be 32 KiB. Events are exchanged in sync with every app (§9) and kept in the app's
  local store. Apps need the choices, not the trace.
- The event ID covers the proof's hash, so the proof cannot be exchanged, and one signature over
  the record covers the trace.
- The proof is kept as long as the record and erased with it. A hash that remains proves
  nothing about the person.

```
ConsentProof = { v: 0,
  surface: "consent_page" | "merge_prompt" | "portal",
  trace,                         the interaction, encoded
  dropped,                       samples removed to make the trace fit
  summary: { durationMs, samples, pointerMoves, touchMoves, scrolls, keys,
             longestGapMs, maxScrollY, inputs: ["keyboard" | "pointer" | "touch"] },
  viewport: { width, height },   CSS pixels
  policyEnd: number | null,      page coordinate where the policy ends and the buttons begin
  endReached: boolean,           proof of read
  button: { id, text, rect: { x, y, width, height } },
  activation: "pointer" | "touch" | "keyboard",
  landing: { x, y } | null,      where the click or touch landed; null for the keyboard
  pressedAt,                     milliseconds since the page was shown
  page? }                        the ID of the page token the page was served with (§12)
```

`page` ties the act to one page the middleware served. A proof of the surfaces `consent_page`
and `merge_prompt` names it; a proof of the portal has none. The proof hash covers it, and so
does the receipt.

Coordinates are page coordinates: CSS pixels from the top left of the document. `button.id` is
`allow_all`, `only_required`, `allow_selected` (§12) or `confirm` (merge prompt, portal).
`button.text` is the button's text as shown, one line of at most 80 characters. The proof hash
is the canonical hash of the proof. **hash**

**Trace.** The page collects the interaction on itself only, from when it is shown until the
press. Nothing is sent before a button is pressed. Samples are joined by `;`:

| Sample               | Kinds                                                                                                                                                     |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<kind><dt>,<x>,<y>` | `m` pointer move, `d` pointer down, `u` pointer up, `a` touch start, `t` touch move, `e` touch end: the point. `s` scroll: the scroll offsets of the page |
| `k<dt>,<class>`      | A key press. `<class>`: `t` Tab, `e` Enter, `s` Space, `a` arrow, `p` Page Up, Page Down, Home or End, `o` other. Which key was pressed is not recorded   |

`<dt>` is the time since the sample before (since the page was shown, for the first), in
milliseconds. Numbers are decimal, without leading zeros, not negative. Example:
`s400,0,600;m250,300,880;m16,310,900;d120,312,905;u85,312,905`.

| Limit               | Value             |
| ------------------- | ----------------- |
| Length of the trace | 32 768 characters |
| Samples             | 4096              |
| Time of a sample    | 24 hours          |
| Coordinate          | 1 000 000         |

A longer trace is thinned (`thinTrace`): every second sample of a run of moves or scrolls is
dropped until it fits; presses, releases and key presses are kept.

**Verification** (`verifyProof`) is pure and reproducible:

1. The proof has the shape above and the trace decodes.
2. `summary` is the summary of the trace.
3. The last sample is the press, at `pressedAt`: `u` for `pointer`, `e` for `touch`, a key press
   of class `e` or `s` for `keyboard`.
4. For `pointer` and `touch`, `landing` is the point of that sample and lies **within the
   button's boundaries**, edges included; so does the pointer down or touch start before it.
5. `endReached` is true exactly when `policyEnd` is not `null` and
   `maxScrollY + viewport.height ≥ policyEnd`.
6. `page` is present exactly when the surface is a page of the middleware.

A consent with very little interaction is valid: a keyboard or screen reader user may produce one
key press. `verifyConsentProof` also checks that the proof's hash is the record's `proof` and
that the choices fit the button: `allow_all` grants everything offered, `only_required` nothing.

**Receipt.** The middleware signs each consent record: a JWS of type `consentedge-receipt+jws`
with the payload `{ iss, iat, evt }`. `iss` is the site's origin, `evt` the event ID. The ID
covers the party, the policy version, the root and block hashes, the choices and the proof hash,
so they are signed together. A receipt does not expire.

### State

`computeGrant` gives the state of one party for one declaration from the party's events:

1. Take the records that name the declaration. A `consent` that offered it allows it if it is in
   `granted` and declines it otherwise. A `withdrawn` that lists it withdraws it. A `merged`
   that carries it allows it, and one that lists it in `answered.declined` declines it. Equal
   IDs count once.
2. Order by `occurredAt`, then by `id`.
3. An allowing record is set aside if a withdrawal precedes it by at most the skew window
   (default 0). The last record not set aside decides.

| State       | The deciding record                                                             | Entitles |
| ----------- | ------------------------------------------------------------------------------- | -------- |
| `granted`   | allows the declaration at its current revision, and the consent has not expired | yes      |
| `outdated`  | allows it for another revision                                                  | no       |
| `expired`   | allows it, but the validity has run out                                         | no       |
| `declined`  | is a consent that offered it and did not allow it                               | no       |
| `withdrawn` | is a withdrawal                                                                 | no       |
| `none`      | there is none. Not a refusal                                                    | no       |

The state depends only on the set of events. Within one identity the latest record decides.

**Consent version.** A counter per party: the number of the party's `consent`, `withdrawn` and
`merged` events, each ID once. Two holders of the same records compute the same number. The
subject digest (§9) stands beside it for validation.

**Validity and asking again.** A site has two periods, both ISO 8601 durations (§11, "Site
settings"):

| Period         | Default | Meaning                                                                                             |
| -------------- | ------- | --------------------------------------------------------------------------------------------------- |
| Validity       | `P1Y`   | The hard expiry. A grant reads `expired` when its consent was given at least the validity ago       |
| Ask-again lead | `P90D`  | From the validity minus the lead on, the party is asked again. Until it answers, the consent counts |

- There is one validity for the whole consent, not one per declaration. A year counts as 365
  days and a month as 30.
- The time counts from the consent record, and for a carried grant from the visitor's consent
  (`givenAt`).
- A grant that is due reads `granted` and carries `askAgain: true` (`isAskAgainDue`). It
  entitles as before, up to the hard expiry. The prompt offers it again (§8).
- The answer is a new consent record of the same party. It starts a new validity for what it
  grants.
- The lead is shorter than the validity (`periodsProblem`). Without a lead the party is asked
  only once the consent has expired.
- `grantExpiry({ validity, askAgainLead }, now)` gives both periods to `computeGrant`,
  `computeConsentState` and `refreshConsentState`.

**Presented.** `answersOf` lists the answers of a party in the order they were given: one for
every `consent` record, with its `presented`, and one for every `merged` record that carries
`answered`. `presentedFor(events, version)` is the union of what the answers for one policy
version presented. Answers at or before a completed erasure of everything do not count.

**Erasure.** An erasure of everything is a `request_erasure` without `declaration`. It is
completed by a `request_completed` of the same subject that names the same `request`. Whoever
recorded the two (the app, the middleware, core) does not matter. From then on:

- The party's records at or before the completion no longer count (`erasurePosition`): every
  grant reads `none` and `answered` is `null`, as if the party had never answered. Core, the
  middleware and the app compute this from the same records. What the party chooses afterwards
  counts as usual. The consent version and the digest still cover every record.
- Core deletes the proofs of consent of the party, and of every visitor a `merged` record of the
  party links: that proof is the same person's trace. A consent record core already has is not
  taken again, so a proof does not come back when the same consent is sent once more.
- The records themselves stay in the hash-chained log: an ID, choices and hashes, no text and no
  trace. Removing an entry would break the chain.

An erasure with `declaration`, and one that is requested but not completed, change no state.

A `request_export` or `request_erasure` the middleware records (a visitor asks on the site) is a
request core follows: it is handed to the app like one filed in the privacy portal. Its ID is
the event's `request`. A request the app records itself is the app's to carry out and to
complete.

**Consent state.** What core answers and the middleware's cookies carry:

```
ConsentState = { subject, policyVersion: number | null, consentVersion, digest?,
                 answered: { version, at } | null,     the party's latest answer
                 presented: [declaration ID],          for the version `policyVersion`, sorted
                 grants: { <declaration ID>: { state, revision?, since?, gpc?, askAgain? } } }
```

`answered` is the latest answer: a consent record, or the visitor's answer a merge carried.
`presented` lists what the party was presented with for the policy version the state was
computed against, required declarations included; it is empty when no version is in force.
`since` is when the consent was given. `gpc: true` marks a grant given while the signal was set.
`askAgain: true` marks a grant that still counts and is to be asked again now.
`refreshConsentState(state, expiry)` brings a state that was written earlier up to the moment:
it sets `expired` and sets or removes `askAgain`.

### Identity merge

An anonymous visitor signs in. `mergeConsent(anonymousRecords, accountRecords, currentPolicy)`
decides; it records nothing. Only optional declarations whose owner is a person take part. Only
`granted` is a grant, and only `withdrawn` is a refusal.

| Visitor       | Account         | Policy versions of the two sides | Result                              |
| ------------- | --------------- | -------------------------------- | ----------------------------------- |
| `granted`     | `withdrawn`     | any                              | conflict `withdrawal_against_grant` |
| `withdrawn`   | `granted`       | any                              | conflict `withdrawal_against_grant` |
| `granted`     | `granted`       | any                              | nothing moves                       |
| `granted`     | any other state | the same, or a side has none     | the grant is carried                |
| `granted`     | any other state | different                        | conflict `different_versions`       |
| anything else | any             | any                              | nothing moves                       |

- The policy version of a side is the one it answered last (`answersOf`): that of its latest
  `consent` record, or of the answer an earlier merge carried.
- A merge only carries positives. "Never consented" and a declined offer are not refusals, and
  a visitor's withdrawal is not carried.
- **The merge carries the answered version.** The result of `mergeConsent`, and the merge
  record, also say which policy version the visitor answered last (`answered`: its number and
  root hash, when, and what was presented for it). With the record the account counts as having
  answered that version. This tells "answered an old version" from "never answered anything".
- **What the visitor declined stays declined.** `answered.declined` lists the declarations the
  visitor was presented with for that version and declined, where the account has no standing
  answer of its own: its state is `none`, `outdated` or `expired`. For these the account reads
  `declined` after the merge, and they are not asked again for that version. A decline never
  stands against a grant or a withdrawal of the account: there nothing moves. This is not a
  fourth merge rule; the three rules of the table are unchanged.
- The merge is its own record (`mergeRecord`): one `merged` event for the account that links the
  visitor, names the carried grants and carries the visitor's answer. Nothing earlier is
  rewritten. With conflicts the record is made in the same way, with what is carried whatever
  the answers are.
- With conflicts the middleware asks the user. The confirmed answer is a new `consent` for the
  account and the current policy version (`mergeAnswerRecord`) that offers and presents exactly
  the conflicting declarations. Being the latest record, it supersedes both sides. It has its own
  proof.
- A visitor is linked to one account. A merge of a visitor that a `merged` record of another
  account already names is refused (`conflict`, code `already_merged`): the second account
  never made the visitor's choices.
- A merge is dated like any record: `occurredAt` ahead of now by more than the skew window is
  refused (`in_the_future`). A merge dated far ahead would outrank every later withdrawal.
- A withdrawal core records in the privacy portal is dated after every record the party has, so
  that a consent the middleware dated slightly ahead of core's clock does not outrank it.

### Holdings and deletion

Whenever the SDK stores labelled data or sends it out, it keeps a **holding**:

```
Holding = { subject,                  the party that owns the data
            declaration,              the declaration the data is labelled with
            target: { kind: "host" | "store", name },
            ref,                      what finds the data again at the target
            heldAt }
```

- `target.name` is the host in its normalised spelling (§3), or the name of the store as the
  data-path graph names it (`target` of an output node, §13).
- `ref` is a row key, an object key, or a reference the app gave for a recipient: 1 to 512
  characters without control characters. It is an identifier. A holding never holds the value.
- Holdings are kept by ownership: they are found by `subject`. `holdingKey` is everything but
  the time; the SDK keeps one holding per key.
- The app answers "what do you hold of this party" from its holdings. An export contains them
  as `HoldingsDocument = { v: 0, app, subject, generatedAt, holdings }`.
- The owner is the party the place names: the subject of the row, or the subject a key starts
  with. Where the place names none (a store about nobody, a queue, an outbound host), it is
  the party the code runs for. Without a party nothing is kept.
- Where nothing names the data at the target, `ref` is `-`: an outbound request the app gave
  no reference for, or a write that names no row. A queue message is held while it is in
  transit, under a reference of its own; the holding goes when the message was handled.
- A holding is dropped when the data is gone: the app deleted it, the retention ran out, the
  SDK deleted it, or its deletion task was done.

**Deletion.** When the consent for a declaration ends (a withdrawal, or a later decline), and on
an erasure request, the app goes through the party's holdings of the declarations concerned and
asks `deletionFor` (§3) for each:

| Decision    | What happens                                                                     |
| ----------- | -------------------------------------------------------------------------------- |
| `automatic` | The SDK deletes the data and drops the holding                                   |
| `manual`    | The app sends core a **deletion task**. The holding stays until the task is done |
| `user`      | Nothing is sent. The user is shown the guidance (§12, "Deletion guidance")       |

```
DeletionTask = { v: 0, app, subject, declaration, target, ref,
                 instructions,          the text of the rule; empty when no rule names the target
                 cause: "withdrawal" | "erasure",
                 request?,              the erasure request; present exactly for "erasure"
                 createdAt }
```

The app makes one task per holding, cause and request while that task is open. A decline ends
a consent only where the declaration was allowed before. An erasure makes its own task for a
holding, also when a withdrawal left one open for it. The app keeps a task in its own database
until core has taken it, so that no request waits for core.

The ID of a task is the canonical hash of the task (`deletionTaskId`), so sending it again
changes nothing. **hash** Core keeps a task as `{ id, task, status: "open" | "done", doneAt }`.
The privacy contact sees the tasks in the admin dashboard and marks them done. Core then tells
the app (`deletion_task.done`, §11), and the app drops the holding.

**An erasure request is complete only when all its tasks are done.** `erasureProgress` decides:

1. The app reported the request as `completed`: its automatic deletion ran and its tasks were
   sent. The report says how many tasks it made (`tasks`, §11).
2. Core holds at least that many tasks of the request.
3. Every one of them is `done`.

Only then does core record `request_completed`. Until then the request reads `in_progress` and
the answer to the app's report says how many tasks are open (`openTasks`). An erasure without
manual steps completes with the app's report, as before.

## 8. Entitlements

`entitled` decides whether a declaration may run for **one party** now. Consent is **opt-in
everywhere**: an optional declaration is off until the party allows it.

| Order | Condition                                                                                                                   | Reason when it fails                                                                              |
| ----- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 1     | The policy version in force has the declaration                                                                             | `declaration_not_offered`                                                                         |
| 2     | The declaration's jurisdiction covers the party's                                                                           | `not_in_jurisdiction`                                                                             |
| 2a    | With a path: one of the declaration's zones matches it, or it has none                                                      | `outside_zone`                                                                                    |
| 3     | A required declaration without zones needs nothing more. One with zones was presented to the party for the version in force | `not_presented`                                                                                   |
| 3a    | An optional declaration needs a party                                                                                       | `consent_missing`                                                                                 |
| 4     | The party's kind can consent for the declaration's owner                                                                    | `wrong_party_kind`                                                                                |
| 5     | Global Privacy Control does not refuse the declaration                                                                      | `gpc_refused`                                                                                     |
| 6     | The party's grant reads `granted` at the declaration's current revision                                                     | `consent_missing`, `consent_declined`, `consent_outdated`, `consent_expired`, `consent_withdrawn` |
| 7     | Every declaration it depends on is entitled, by the same rules                                                              | `dependency_not_entitled`                                                                         |

**Who can consent.** The declaration's owner decides.

| Owner          | Who consents                                                                            |
| -------------- | --------------------------------------------------------------------------------------- |
| `person`       | The person, or the anonymous visitor                                                    |
| `organisation` | The organisation, through an authorised representative (a member with `consent.manage`) |
| `public`       | Nobody; such a declaration is required                                                  |

Other members of an organisation are read-only: they are checked against the organisation's
consent and have none of their own. An organisation never consents for a private person. An app
that processes its members' personal data names them as persons.

### Zones

The context of a decision may name the `path` of the request. A declaration with zones (§3) is
then entitled only on a path inside them. Without a path the decision is about the site as a
whole, and zones do not limit it: that is the question the privacy portal asks, and
`entitledAnywhere` answers it for a request.

A **required declaration with zones** is required for using its zone. It needs no consent, but
it must have been presented: the party's state lists it in `presented` for the version in force
(`presented` of the party in the context). Until then it is not entitled, so an API request
inside the zone that reaches it is refused, and a page inside the zone gets the consent page
(§12). The party proceeds with any of the buttons, or leaves.

A request outside the zones of a declaration is not stopped because of it: the declaration is
not available there, like one outside its jurisdiction, and the app leaves the feature out.

### Jurisdictions

A **jurisdiction** is where a visitor is, and the regional rule for the place:
`{ country, region, rule, gpc }`. `resolveJurisdiction({ country, region }, rules)`:

1. The country is trimmed and upper-cased. Missing, not two letters, `XX` or `T1`: the location
   is unknown. `country` and `region` are `null`, and the rule is the fallback rule.
2. The region is upper-cased; `CA` and `US-CA` are both accepted for California.
3. The rule is the first in list order that names the region; otherwise the first that names
   the country; otherwise, when the region is unknown and some rule names a region of the
   country, the fallback rule; otherwise the default rule.

An unknown location gets the strictest rule and is **treated as the European Union**.
For Global Privacy Control the strictest reading is the other way round: the visitor may be
anywhere, so the `gpc` categories of an unknown location are the union of those of all rules.
The same holds for a country whose rules are regional when the region is unknown.

A declaration's `jurisdiction` limits it to the places it names. An empty list means everywhere.

| Selector    | Covers                                               |
| ----------- | ---------------------------------------------------- |
| `EU`, `EEA` | The countries of the group, and the unknown location |
| `DE`        | That country, whatever the region                    |
| `US-CA`     | Exactly that region                                  |

Where no selector covers the visitor's jurisdiction, the declaration is not entitled and not
shown: the feature is not available there.

**Regional rules** are data: `{ id, countries, regions, fallback, default, gpc, review }`.
`review` is `{ status, reviewedOn?, reviewBy?, sources }` and is shown in the admin dashboard.
The list consentedge ships (`REGION_RULES`) is generated from the npm package `@c15t/schema`
3.2.0 (Apache-2.0; see `NOTICE`). Only the country and region lists, the GPC category mapping
and the sources and review data are taken. Consent models, prompts, validity, proof settings and
IAB material are not: consentedge is opt-in everywhere. A deployment may use its own list.

### Global Privacy Control

The signal is the request header `Sec-GPC: 1`. `gpcRefused` lists what it refuses:

- every optional declaration whose category behaves like one of the jurisdiction's `gpc`
  categories (for California and the US privacy states: `measurement`, `marketing`);
- except a declaration the party allowed while the signal was set (`gpc: true` on the grant).

**Switching on a refused declaration.** The signal keeps a declaration out of the automatic
prompt; it does not take the choice away. The user can switch on a refused declaration
themselves, in two places:

- On the site, also as an anonymous visitor. The middleware's policy page shows a control for
  every refused declaration the party could consent to. It opens the consent page with the query
  parameter `switch=<declaration>`. The page then offers exactly that declaration, unselected,
  and the choice is a consent record like any other, with its proof; `context.gpc` is `true`, and
  that is what spares the declaration from the signal afterwards. A choice the page did not
  offer this way is refused.
- In the privacy portal, for a signed-in party.

The signal never creates consent. Its removal is not a withdrawal of a recorded refusal.

### Prompting

`promptDecision` says whether the consent page must be shown, and what it presents. It decides
per declaration and for one path.

1. Only declarations that are active on the path (§3, "Zones") and apply in the jurisdiction
   take part.
2. An optional declaration that the party's kind can consent to and that the signal does not
   refuse is **unanswered** when one of these holds:
   - it was not presented to the party for the policy version in force;
   - its grant reads `none`, `outdated` or `expired`;
   - its grant is to be asked again (`askAgain`, §7).
3. A required declaration takes part only when it has zones and a path is given. It is
   presented when it was not presented to the party for the version in force.
4. If nothing takes part, nothing is asked (`nothing_to_ask`). If nothing is unanswered and
   nothing required is left to present, the party has answered (`answered`).
5. Otherwise the party is asked. The reason is the first that holds: `expired`, `ask_again`,
   `never_asked`, `new_version`, `zone` (everything to present has zones), `new_declarations`.

| Member     | Meaning                                                                                 |
| ---------- | --------------------------------------------------------------------------------------- |
| `needed`   | Whether the consent page must be shown                                                  |
| `offer`    | The unanswered optional declarations, sorted. The page offers exactly these, unselected |
| `required` | The required declarations to present, sorted. The page shows them without a box         |
| `present`  | Both together, sorted: the `presented` of the consent record                            |
| `entry`    | The declarations of `present` that have zones, sorted (§12, "Validation")               |

- **Never asked twice for the same version, per declaration.** A declaration presented once for
  a policy version is not presented again, whichever zone the party enters.
- A new policy version asks again for everything, whatever was answered before: nothing was
  presented for it yet.
- The party's state says what was presented only for the version it was computed against. A
  state for another version counts as "nothing presented".
- Asking again for reasons of time concerns the grants that are due or expired. What the party
  declined for this version is not offered again.
- A declaration the signal refuses is not offered, and is not in `presented`. When the signal
  goes away, it is unanswered and the party is asked for it.
- Without a path every declaration is active and no required declaration is presented: this is
  the question for the site as a whole.

A member who may not consent for the organisation is never asked (`not_authorised`).

## 9. Synchronisation

Core and each app hold the events of the app's parties. Both sides offer events to each other
until they hold the same set. State is a function of the set (§7), so equal sets mean equal
state.

**Sending.** `POST /v1/events` (§11) is idempotent by event ID. Consent records are sent with
their proof (`POST /v1/apps/{app}/consents`); the proof is not part of sync.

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
one asked for. The `sync.poke` webhook (§11) names subjects to exchange at once.

## 10. Authentication

Authentication is asymmetric throughout. There are no shared secrets.

| Caller → callee      | Credential                                                           | Verified against             |
| -------------------- | -------------------------------------------------------------------- | ---------------------------- |
| App server → core    | App token: `Authorization: Bearer <JWT>`                             | The app's JWKS               |
| Middleware → core    | Gate token as bearer token                                           | The middleware's JWKS (§12)  |
| Core → app           | Request signature in `Consentedge-Signature`                         | Core's JWKS                  |
| User → core          | Identity token minted by the app, as bearer token                    | The app's JWKS               |
| App → middleware     | Identity assertion in `Consentedge-Identity` (§12)                   | The app's JWKS               |
| Middleware → app     | Consent token in `Consentedge-Consent` (§12)                         | The middleware's JWKS        |
| Administrator → core | Cloudflare Access JWT or OIDC ID token (RS256). Outside the protocol | The configured issuer's JWKS |

Nothing authenticates a repository or CI to core: they do not talk.

Every kind of token has its own `typ` header and is rejected as any other kind.

| Token              | `typ`                       | Claims                                                                                                                                                                                                                                                                                                                 |
| ------------------ | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App token          | `consentedge-app+jwt`       | `iss` (app slug), `aud` (core's origin), `exp`; optional `iat`, `jti`                                                                                                                                                                                                                                                  |
| Gate token         | `consentedge-gate+jwt`      | The same claims; `iss` is the slug of the app the middleware stands in front of                                                                                                                                                                                                                                        |
| Identity token     | `consentedge-identity+jwt`  | `iss` (app slug), `sub` (the acting person), `sbj` (the party), `auth` (scopes, at least one), `exp`, `jti`; optional `aud`, `iat`                                                                                                                                                                                     |
| Identity assertion | `consentedge-assertion+jwt` | `iss` (app slug), `sub` (the acting person), `sbj` (the party: a person or an organisation), `auth` (scopes, may be empty), `aud` (the site's origin), `exp`; optional `iat`, `jti`                                                                                                                                    |
| Consent token      | `consentedge-consent+jwt`   | `iss` (site origin), `sub` (the party), `st` (consent state), `jur` (jurisdiction), `ent` (entitled declarations, sorted), `gpc`, `iat`, `exp`; optional `aud` (app slug), `jti`                                                                                                                                       |
| Visitor cookie     | `consentedge-visitor+jwt`   | `iss` (site origin), `sub` (a device subject), `st` (its consent state), `iat`, `exp` (when the cookie ends, §12)                                                                                                                                                                                                      |
| Party cookie       | `consentedge-party+jwt`     | `iss`, `sub` (a person or organisation), `st`, `iat`, `exp`                                                                                                                                                                                                                                                            |
| Page token         | `consentedge-page+jwt`      | `iss` (site origin), `srf` (`consent_page` or `merge_prompt`), `ver` and `root` (the policy version shown), `off` (the offer, sorted), `pre` (everything presented, required declarations included, sorted), `at` (served at, in milliseconds), `iat`, `exp`, `jti`; optional `sub` (the party the page was served to) |
| Consent receipt    | `consentedge-receipt+jws`   | `iss` (site origin), `iat`, `evt` (event ID). No `exp` (§7)                                                                                                                                                                                                                                                            |
| Request signature  | `consentedge-request+jwt`   | `iss` (core's origin), `htm`, `htu`, `bh`, `iat`, `exp`, `jti`; optional `aud` (app slug)                                                                                                                                                                                                                              |

Rules:

- **No `org` claim.** A token names one party. `sub` and `sbj` belong to the issuing app. For a
  person party `sbj` equals `sub`.
- **Lifetime.** App, gate and identity tokens, identity assertions and consent tokens are valid
  for at most 5 minutes: `exp ≤ now + 300 s`, with a clock tolerance of 30 seconds.
- **Audience.** Core requires `aud` of app, gate and identity tokens to be its own origin.
- **Identity token.** Core accepts a token once (by `jti`). Authority is the app's assertion.
  Scopes: `consent.manage`, `data.request`.
- **Request signature.** A JWT that binds one request: `htm` is the method in upper case, `htu`
  the full URL including the query, `bh` the hash of the body bytes (of the empty string for no
  body). Lifetime 60 seconds by default; a verifier accepts at most 300. The receiver rejects a
  `jti` it has seen.
- **Key sets** are fetched over `https:` (`http:` for the local machine), without following
  redirects.

Verification failures have a code: `malformed`, `unsupported_algorithm`, `unknown_key`,
`bad_signature`, `wrong_type`, `expired`, `not_yet_valid`, `lifetime_too_long`, `wrong_issuer`,
`wrong_audience`, `invalid_claims`, `request_mismatch`, `jwks_unavailable`.

## 11. Endpoints and webhooks

Route parameters are written `{name}` here and `:name` in `ROUTES`. Shapes are named after
their schema in `packages/schema/src/api/`; a schema `XSchema` parses to the type `X`.

### Endpoints of core

| Method and path                                        | Caller                   | Request                 | Response                      |
| ------------------------------------------------------ | ------------------------ | ----------------------- | ----------------------------- |
| `POST /v1/events`                                      | app, middleware          | `EventsBatchRequest`    | `EventsBatchResponse`         |
| `GET /v1/sync/root`                                    | app                      |                         | `SyncRootResponse`            |
| `GET /v1/sync/buckets/{n}`                             | app                      |                         | `SyncBucketResponse`          |
| `GET /v1/subjects/{subject}/events`                    | app                      |                         | `SubjectEventsResponse`       |
| `POST /v1/apps/{app}/policy/observed`                  | middleware               | `PolicyObservedRequest` | `PolicyObservedResponse`      |
| `GET /v1/apps/{app}/policy`                            | middleware, app          |                         | `PolicyInForceResponse`       |
| `GET /v1/apps/{app}/settings`                          | middleware, app          |                         | `SiteSettings`                |
| `GET /v1/apps/{app}/policy/versions`                   | middleware, app          |                         | `PolicyVersionsResponse`      |
| `GET /v1/apps/{app}/policy/versions/{number}`          | middleware, app          |                         | `PolicyVersionRecord`         |
| `POST /v1/apps/{app}/policy/authored`                  | administrator            | `PolicyAuthoredRequest` | `PolicyObservedResponse`      |
| `POST /v1/apps/{app}/policy/versions/{number}/approve` | the privacy contact      | `PolicyApproveRequest`  | `PolicyDecisionResponse`      |
| `POST /v1/apps/{app}/policy/versions/{number}/reject`  | the privacy contact      | `{}`                    | `PolicyDecisionResponse`      |
| `POST /v1/apps/{app}/consents`                         | middleware               | `ConsentRequest`        | `ConsentResponse`             |
| `GET /v1/apps/{app}/consents/{id}/proof`               | administrator            |                         | `ConsentProofResponse`        |
| `GET /v1/apps/{app}/subjects/{subject}/consent`        | middleware, app          |                         | `ConsentStateResponse`        |
| `POST /v1/apps/{app}/merges`                           | middleware               | `MergeRequest`          | `MergeResponse`               |
| `POST /v1/apps/{app}/findings`                         | middleware               | `FindingsRequest`       | `ReportResponse`              |
| `POST /v1/apps/{app}/drift`                            | middleware               | `DriftRequest`          | `ReportResponse`              |
| `POST /v1/apps/{app}/csp-reports`                      | middleware               | `CspReportsRequest`     | `ReportResponse`              |
| `POST /v1/requests/{id}/status`                        | app                      | `RequestStatusReport`   | `RequestStatusReportResponse` |
| `POST /v1/apps/{app}/deletion-tasks`                   | app                      | `DeletionTasksRequest`  | `DeletionTasksResponse`       |
| `GET /v1/apps/{app}/deletion-tasks`                    | the privacy contact, app |                         | `DeletionTasksListResponse`   |
| `POST /v1/apps/{app}/deletion-tasks/{id}/done`         | the privacy contact      | `{}`                    | `DeletionTaskDoneResponse`    |
| `POST /v1/apps/{app}/waiting`                          | middleware, app          | `WaitingReport`         | `WaitingReportResponse`       |
| `GET /.well-known/jwks.json`                           | anyone                   |                         | JWKS                          |

Request bodies are strict: an unknown member is refused.

**`POST /v1/events`** takes 1 to 500 events without `id` and answers one result per event, in
request order: `stored`, `duplicate`, or `rejected` with a reason. The receiver computes the
IDs. A malformed event refuses the whole batch (`invalid_event`).

| Reason                                                                                                | Meaning                                                        | Final |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ----- |
| `foreign_app`                                                                                         | The event's app is not the caller's                            | yes   |
| `proof_required`                                                                                      | A `consent`: it goes to `POST /v1/apps/{app}/consents`         | yes   |
| `origin_not_allowed`                                                                                  | The caller may not record this origin or type (§7)             | yes   |
| `missing_authority`                                                                                   | The actor's authority does not cover the event type            | yes   |
| `in_the_future`                                                                                       | `occurredAt` is ahead of now by more than the skew window      | no    |
| `unknown_declaration`                                                                                 | Core does not know the policy version or a declaration named   | no    |
| `not_the_data_subject`, `actor_required`, `not_optional`, `wrong_party_kind`, `presented_not_offered` | §7, who may record what                                        | yes   |
| `deadline_too_late`                                                                                   | A request's `deadline` is more than 31 days after `occurredAt` | yes   |

**Site settings.** `GET /v1/apps/{app}/settings` answers what an administrator set for the
site:

| Member            | Value                                                                            | Default       |
| ----------------- | -------------------------------------------------------------------------------- | ------------- |
| `validity`        | The ISO 8601 duration a consent lasts: the hard expiry (§7)                      | `P1Y`         |
| `askAgainLead`    | The ISO 8601 duration before the expiry from which the party is asked again (§7) | `P90D`        |
| `cspMode`         | `report-only` or `enforce` (§12)                                                 | `report-only` |
| `regionRules`     | The IDs of the regional rules chosen for the site, or `null` for all (§8)        | `null`        |
| `rightsSections`  | The deployment's rights sections, each `{ jurisdiction, locale, markdown }` (§4) | none          |
| `rightsVariables` | The current values of the variables the rights sections use (§4)                 | none          |

Core is the one place these are kept. The ask-again lead is shorter than the validity
(`periodsProblem`); core refuses other settings. A site that names a validity and no lead gets
the default lead, or `PT0S` (asked again only after the expiry) when its validity is not longer
than the default lead. The middleware reads the settings here and
caches them like the policy in force; it has no variables for them. Until core has answered once
it uses the defaults (`DEFAULT_SITE_SETTINGS`). Core computes consent states with the same two
periods, so a consent is due and expires at the same moments for both.

**`POST /v1/apps/{app}/policy/observed`** takes `{ content, observedAt }`: the `PRIVACY.md` as
the app served it. The answer is `{ status: "known", version }` when the content is the app's
latest version, `{ status: "created", version }` when it is new, and
`{ status: "invalid", issues: [{ code, line, message }] }` when it does not parse.

**`GET /v1/apps/{app}/policy`** answers `{ version, content, pending }`: the version in force
with its text, the variable values it was approved with (`version.variables`), and the number of
the latest version that awaits approval. 404 while no version is in force. The middleware
renders the policy from this (§4).

**`POST …/approve`** takes `{ variables, effectiveAt? }`. Every variable the policy uses needs a
value. It answers the version, or `invalid_transition`.

**`POST /v1/apps/{app}/consents`** takes `{ event, proof, receipt }`: one `consent` record, its
proof and the middleware's receipt. Core verifies the receipt and the proof (§7) and answers
`{ id, status: "stored" | "duplicate", state }`. `invalid_proof` otherwise.

**`GET /v1/apps/{app}/subjects/{subject}/consent`** answers the party's `ConsentState` against
the policy version in force.

**`POST /v1/apps/{app}/merges`** takes `{ anonymous, account, occurredAt, answer? }`.

- Without conflicts core records the merge and answers `{ status: "merged", events, state }`.
- With conflicts and no `answer`, core records nothing and answers
  `{ status: "conflict", conflicts, carry }`.
- The middleware asks the user and sends the request again with `answer`: a consent record made
  with `mergeAnswerRecord`, its proof and its receipt. Core then records both.

**Reports.** `POST …/findings` takes `{ findings: [Finding] }`, `POST …/drift` takes
`{ reports: [DriftReport] }`, `POST …/csp-reports` takes `{ reports: [CspViolation], receivedAt }`
(§12). Each takes 1 to 500 entries and answers `{ accepted }`.

**`POST /v1/requests/{id}/status`** lets the app report the status of a data-subject request.
The body is the document of `GET /requests/{id}` (below). The answer is the request as core
holds it: `{ id, kind, status, deadline, completedAt, openTasks }`. An erasure the app reported
as `completed` stays `in_progress` at core while deletion tasks are open or missing (§7,
"Holdings and deletion").

**Deletion tasks.** `POST /v1/apps/{app}/deletion-tasks` takes `{ tasks: [DeletionTask] }`, 1 to
500 tasks without `id`, and answers one result per task, in request order: `stored`,
`duplicate`, or `rejected` with the reason `foreign_app` or `unknown_request`. Core computes the
IDs. `GET /v1/apps/{app}/deletion-tasks` answers `{ tasks, next }`: the tasks as core keeps them
(`{ id, task, status, doneAt }`), oldest first, at most 500, and the cursor of the next page or
`null`. The query parameters `status` (`open` or `done`), `subject`, `request` and `cursor`
narrow the list. The privacy contact reads it in the admin dashboard; the app reads it to catch
up on tasks that were marked done. `POST …/deletion-tasks/{id}/done` marks a task done and
answers `{ task }`; doing it again changes nothing.

- The list is ordered by the task's `createdAt`, then its ID. The cursor is opaque.
- Only the privacy contact of the app marks a task done (`not_privacy_contact` otherwise). An
  administrator who is not the contact can read the list.
- A task is `rejected` as `unknown_request` unless core holds an erasure request with that ID
  for the task's subject. A task whose subject belongs to another app is `foreign_app`.
- A status report without `tasks` leaves the number an earlier report named. Completing an
  erasure by hand in the admin dashboard counts as the app's report and waits for open tasks
  all the same.
- A task that arrives for an erasure core has already completed is stored and listed. It does
  not open the request again.

**Waiting records.** No record may be lost when core cannot be reached. A Worker that hands
records to a queue also consumes that queue's dead-letter queue: it keeps such a record in
durable storage and offers it again on its scheduled run, until core takes it. With
`POST /v1/apps/{app}/waiting` the Worker tells core how many records wait:
`{ waiting, since, reportedAt }`. `waiting` is the number of records held for retry, `since`
the time since which the oldest of them waits (`null` exactly when nothing waits), `reportedAt`
when the Worker counted. The report names no party and no record. An app with the SDK has no queue of its own: its
events and deletion tasks rest in its database until core takes them, a refusal that may pass
is offered again without end, and the app reports how many of both wait. A count of nothing is
reported once after something waited. Core knows from the token
whether the middleware (`gate`) or the app reports, keeps the latest report of each and answers
it: `{ source, waiting, since, reportedAt }`. A report counted before the one core holds changes
nothing. The admin dashboard shows the numbers. Core counts what waits in its own queues
itself: it consumes its dead-letter queue into its database and offers each message again on
its scheduled run, with a wait that grows to at most one hour, until the message is delivered
or has nobody to go to.

### Endpoints the app implements

Under the base URL the app registers at core. Core signs every call (§10).

| Method and path              | Request                                        | Response                |
| ---------------------------- | ---------------------------------------------- | ----------------------- |
| `POST /export`               | `{ request, subject, deadline }`               | `{ id }`                |
| `POST /erase`                | `{ request, subject, declaration?, deadline }` | `{ id }`                |
| `GET /requests/{id}`         |                                                | `RequestStatusResponse` |
| `POST /webhooks`             | A webhook (below)                              | any 2xx                 |
| `GET /.well-known/jwks.json` |                                                | JWKS                    |

An erasure with `declaration` erases only the data labelled with that declaration.

```
RequestStatusResponse: {
  id, kind: "export" | "erasure",
  status: "pending" | "in_progress" | "completed" | "failed",
  completedAt?,
  tasks?,                            // erasures: the number of deletion tasks the app made
  download?: { url, expiresAt }      // completed exports
}
```

For an erasure, `completed` says that the app's own part is done: its automatic deletion ran and
its deletion tasks were sent (§7).

`download.url` is an `https:` URL of at most 2048 characters (`http:` only for `localhost`,
`127.0.0.1` and `[::1]`).

The app also serves three paths for the middleware (§12).

### Webhooks

A webhook is a signed `POST` to `/webhooks` under the app's base URL. The envelope is
`{ v: 0, id, sentAt, type, … }`. `id` is the same on every delivery attempt.

| `type`               | Further members                                                             | The app                       |
| -------------------- | --------------------------------------------------------------------------- | ----------------------------- |
| `sync.poke`          | `subjects: [subject]`                                                       | Exchanges those subjects (§9) |
| `policy.in_force`    | `app`, `number`, `root`, `effectiveAt`, `tier`                              | Reads the policy in force     |
| `request.created`    | `request`, `kind`, `subject`, `deadline`; optional `declaration`            | Records the request           |
| `deletion_task.done` | `task` (the task's ID), `subject`, `declaration`, `target`, `ref`, `doneAt` | Drops the holding (§7)        |

A lost webhook loses time only.

**The middleware is poked too.** When records of a subject change without the middleware, core
sends the `sync.poke` body, signed the same way (audience: the app slug), as a `POST` to
`/.well-known/consentedge/poke` of the app's site. That is the case for what core records
itself (a consent or a withdrawal in the privacy portal, the events of a request) and for
events the app submits. The middleware verifies the signature against core's key set and asks
core for the consent state of each person and organisation named. It keeps that state as
core's own: it outranks every state the middleware held before, so a withdrawal made in the
portal counts from the party's next request on the site. A repeated poke changes nothing. Core
tries again until the middleware answers 2xx. A site without a registered middleware gets none.

## 12. The middleware

The middleware is a Worker on the site's routes, in front of the app. It serves the consent.
No page view waits for core: the middleware decides from signed state it holds, and reports to
core after the response.

### Names

| Name                                     | Direction                      | Content                                                   |
| ---------------------------------------- | ------------------------------ | --------------------------------------------------------- |
| `Consentedge-Identity` header            | app → middleware, on responses | An identity assertion, or `none` when nobody is signed in |
| `Consentedge-Processed` header           | app → middleware, on responses | The declarations the request actually processed           |
| `Consentedge-Consent` header             | middleware → app, on requests  | A consent token                                           |
| `__Host-consentedge` cookie              | middleware ↔ browser           | The visitor cookie                                        |
| `__Host-consentedge-party` cookie        | middleware ↔ browser           | The signed-in party's consent state                       |
| `__Host-consentedge-identity` cookie     | middleware ↔ browser           | The last identity assertion                               |
| `data-consentedge-declaration` attribute | app's HTML                     | Ties a script tag to a declaration                        |

The middleware removes the three headers at its border: a `Consentedge-Consent` a client sent
never reaches the app, and the two response headers never reach the browser. On a plain `http:`
site (the local machine) the cookies are named without `__Host-`.

| Path                                      | Served by  | Content                                                                  |
| ----------------------------------------- | ---------- | ------------------------------------------------------------------------ |
| `/.well-known/consentedge/PRIVACY.md`     | app        | The policy, `text/markdown; charset=utf-8`                               |
| `/.well-known/consentedge/routes.json`    | app        | The route map (§13), `application/json`                                  |
| `/.well-known/consentedge/identity`       | app        | `{ assertion }` for the cookies of the request, or `{ assertion: null }` |
| `/.well-known/consentedge/gate-jwks.json` | middleware | The middleware's public keys                                             |
| `/.well-known/consentedge/consent`        | middleware | The consent page, and where it posts the choice                          |
| `/.well-known/consentedge/policy`         | middleware | The policy as served to this party                                       |
| `/.well-known/consentedge/merge`          | middleware | The identity merge prompt                                                |
| `/.well-known/consentedge/csp-report`     | middleware | Intake of Content-Security-Policy reports                                |
| `/.well-known/consentedge/report`         | middleware | Intake of the page script's reports                                      |
| `/.well-known/consentedge/gate.js`        | middleware | The page script                                                          |
| `/.well-known/consentedge/poke`           | middleware | Where core says that records of subjects changed (§11, "Webhooks")       |

The middleware answers its own paths and never forwards them. The query parameter `return`
carries the page to go back to after a choice.

### Identity

The app says who the party of a request is with an **identity assertion** (§10): `sbj` is the
party, `sub` the person acting, `auth` what the person may do for the party. A member who is not
an authorised representative has an empty `auth`. `aud` is the origin of the site. The middleware
accepts only an assertion whose `aud` is its own site, so an assertion made for another site
that uses the same app slug and keys is not accepted.

- The app sets `Consentedge-Identity` on responses. The middleware keeps the last assertion in
  its identity cookie.
- When the middleware holds no valid assertion, it asks the app's identity path, forwarding the
  request's cookies.
- Without an assertion the party is the anonymous visitor of the visitor cookie, or nobody.

### The visitor cookie

| Attribute  | Value                                                                                   |
| ---------- | --------------------------------------------------------------------------------------- |
| Name       | `__Host-consentedge`: first-party, bound to the site's exact host, no `Domain`          |
| Attributes | `Path=/; Max-Age=<lifetime>; HttpOnly; SameSite=Lax; Secure`                            |
| Value      | A JWT of type `consentedge-visitor+jwt`, signed by the middleware (§10)                 |
| Payload    | `sub`: `device:` and 128 random bits; `st`: the consent state, with the consent version |
| Set        | Only when the visitor makes a choice                                                    |

- The ID is random. It is not derived from the IP address, the user agent or any fingerprint.
- **Lifetime.** The cookie lasts as long as the consent in it: the site's validity, counted
  from the visitor's last answer (`answered.at` of the state), not from when the cookie is set.
  `visitorCookieMaxAge(state, validity, now)` gives the seconds that are left; `Max-Age` and the
  token's `exp` are both that. Setting the cookie again, for a withdrawal or a new key, does not
  extend it; a new consent does. When nothing is left, the middleware removes the cookie.
  Browsers cap the lifetime of a cookie (Chrome at 400 days), so a longer validity ends earlier
  for an anonymous visitor.
- The state in the cookie is refreshed before use (`refreshConsentState`): for expiry and for
  the ask-again lead.
- **Key rotation.** The middleware verifies against its own key set, which lists the current key
  and retired keys still accepted. A cookie signed with a retired key is signed again with the
  current one on the same response. A cookie that does not verify is ignored: the visitor is new.
- An erasure request removes the cookie.

The party cookie keeps the signed-in party's state the same way, for one hour; the middleware
renews it from core after responses, at the latest every five minutes, and at once when core
pokes it (§11, "Webhooks").

**Which state stands.** The middleware also keeps a signed-in party's state in its cache. Of the
cookie's state and the cached one, the one with the higher consent version stands; with equal
versions the one written later; and a state core handed over on its own account (after a poke,
or after core refused a record) outranks everything written before it. A state the middleware
computed itself stands against an older state of core for as long as the record it was computed
from is held for retry (§11, "Waiting records"). There is no time after which the choice is
dropped: while the record waits, the party's choice stays in effect.

**No effect without a record.** A consent, a withdrawal, an erasure request and a merge answer
are handed to the middleware's outbox queue before the response. If the queue does not take the
record, the middleware answers status 503 and sets nothing: the choice has no effect. If core
later refuses the record for good (a 4xx status other than 401, 408 and 429, or a final
rejection of an event), the state the middleware computed from it is dropped: a signed-in party
gets core's state at once, and a visitor's cookie is removed at its next request, so the visitor
is asked again. Nothing is processed for long on a consent of which no record exists.

**Waiting.** A message of the outbox that core cannot take is retried. When its retries run out
it arrives in the dead-letter queue, which the middleware consumes: it keeps the message in
durable storage and offers it to core again on its scheduled run, until core takes it or
refuses it for good (§11, "Waiting records"). Reports (findings, drift,
Content-Security-Policy violations) are held and offered again in the same way. They are not
records: the number the middleware reports counts consents, merges and events only.

### The consent header

For every forwarded request the middleware sets `Consentedge-Consent` to a consent token (§10):
the party, its consent state, its jurisdiction (`jur`), the declarations it is entitled to for
this request (`ent`) and whether the signal was set (`gpc`). The app verifies it against the
middleware's key set. `iss` is the site's origin, `aud` the app slug.

### Validation before forwarding

`clientRequestKind` tells a web page from an API request:

1. If the request has `Sec-Fetch-Mode`: a page exactly when the value is `navigate`.
2. Otherwise a page when the method is `GET` or `HEAD` and `Accept` names `text/html` or
   `application/xhtml+xml` with a quality above 0. A wildcard does not count.
3. Everything else is an API request.

The middleware looks the request up in the route map (`declarationsForRequest`, §13), decides
each declaration for the request's path (§8), asks `promptDecision` for the same path and acts:
`routeAction(kind, decisions, ask, entry)`. `ask` is `present` of the prompt decision when a
prompt is needed, `entry` its `entry`; both are empty when it is not.

| Situation                                                                                                       | API request                                      | Web page                                     |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------- |
| A declaration is not offered by any approved version                                                            | Problem `declaration_not_offered`, status 503    | Forwarded; the page shows a warning          |
| An answer is missing for a declaration the route reaches, and the party must be asked for it at this visit (§8) | Problem `consent_required`, status 403           | The consent page                             |
| An answer is missing, and the party is not asked at this visit                                                  | Problem `consent_required`, status 403           | Forwarded; the app leaves the feature out    |
| The party is inside a zone with declarations it has not answered (`entry`)                                      | As the rows above say for what the route reaches | The consent page, whatever the route reaches |
| A declaration is not available in the jurisdiction, or not active on the path                                   | Forwarded; the app leaves the feature out        | The same                                     |
| Everything is entitled                                                                                          | Forwarded                                        | Forwarded                                    |

The party is asked at a visit only as "Prompting" (§8) says: it never answered, its consent
expired or is due again, a new policy version is in force, new declarations are offered, or it
entered a zone. A party that declined or withdrew, a declaration the signal refuses, one the
party cannot consent to and one whose dependency is not entitled are all "not asked": the page
is served and the app leaves the feature out. Nobody is sent to the consent page twice for one
declaration and one policy version.

**Zones.** Outside zones a page is interrupted only for what its route needs. A zone is asked
at its entry: the first page request on a path inside the zone gets the consent page for the
declarations that are active there and unanswered, required ones included. An API request
inside a zone is refused when its route reaches a declaration without the needed answer, as
everywhere; a required declaration of the zone that was not presented yet is such a
declaration (`not_presented`).

The two problems carry `declarations` (sorted); `consent_required` also carries `consent`, the
path of the consent page.

**Before approval.** Until a new policy version is approved, the previous one stays in force and
the app keeps working with existing permissions. Only an endpoint that needs a permission no
approved version offers fails or warns.

### Verification after

The app lists the declarations a request actually processed in `Consentedge-Processed`: IDs,
each once, sorted, joined by `, `. An absent header means the app did not say; an empty one means
nothing was processed. The middleware removes the header and compares
(`compareProcessed(processed, reachable, entitled, active)`). `active` are the declarations that
are active on the request's path; a declaration that ran outside its zones is listed as that and
not also as not entitled:

| Drift kind                | Meaning                                                                                       |
| ------------------------- | --------------------------------------------------------------------------------------------- |
| `processed_unmapped`      | A declaration the route map does not list for the route                                       |
| `processed_not_entitled`  | A declaration the party was not entitled to                                                   |
| `processed_missing`       | The response has no header                                                                    |
| `processed_invalid`       | The header has entries that are not declaration IDs                                           |
| `route_unmapped`          | The route map has no entry for the request                                                    |
| `route_map_missing`       | The app serves no usable route map                                                            |
| `declaration_not_offered` | The route can reach a declaration no approved version offers                                  |
| `processed_outside_zone`  | A declaration ran on a path that is in none of its zones                                      |
| `route_outside_zone`      | The route can reach a declaration whose zones do not cover the route (`routeZoneIssues`, §13) |

A `DriftReport` is `{ kind, method, path, declarations, policyVersion, count, seenAt }`. `path`
is the route pattern if the map has the route, otherwise the path without query.

`route_unmapped` is reported only for a successful response that carries the header. A response
without it did not come from a handler of the app: it is a file of the site or one of the SDK's
own endpoints (the key set, the endpoints for core), which the route map does not list.

### The consent page

A full page of the middleware. It shows the policy as rendered (§4) with every optional box
**unselected**. The buttons stand below the policy, at its end; reaching them is the proof of
read.

The page presents what `promptDecision` says for the path the party came from (`present`): the
unanswered optional declarations with a box each (`offer`), and the required declarations of the
zone without a box (`required`). The path is that of the `return` parameter, without its query.
When the party came from a page of the middleware itself, such as the policy page, there is no
path: the question is for the site as a whole (§8). It is the same page, with the same buttons and the same proof,
whether it presents the whole policy at the first visit or two declarations at the entry of a
zone. A party that has not answered the policy version in force is shown the whole policy. A
party that has is shown the free text and only the declarations the page presents
(`renderPolicy` with `only`): the ones of the zone it enters, or the ones that are due again. A
page that presents only required declarations offers nothing: every button then grants
nothing, and the record says what was presented. The consent record names `present` as
`presented` (§7), so none of it is presented again for this policy version.

| Button           | Grants                       | Prominence |
| ---------------- | ---------------------------- | ---------- |
| `allow_all`      | Every offered declaration    | primary    |
| `only_required`  | Nothing                      | primary    |
| `allow_selected` | The boxes the party selected | secondary  |

"Allow all" and "Only required" are equally prominent. `consentChoices` gives what a press
grants; a selected declaration whose offered dependency is not selected is left out. The page
records the proof of consent (§7). The middleware makes the consent record, signs the receipt,
hands record, proof and receipt to its outbox for core, and sets the cookie.

**The page token.** A choice is taken only from a page the middleware served. With every consent
page and merge prompt it serves to a navigation (`Sec-Fetch-Mode: navigate` and
`Sec-Fetch-Dest: document`; a browser that sends neither header is taken at its word) the
middleware issues a page token (§10) and puts it into the page. A page a script fetched, or a
frame shows, gets none. The page posts the token back with the choice. The middleware takes the
choice only if:

1. the token verifies against its own keys and is not older than one hour;
2. it is for this page, this policy version and root, exactly this offer (`off`) and exactly
   what was presented (`pre`), and the party of the request (`sub`; absent for a visitor without
   a cookie);
3. the press is not dated before the page was served: `now − at + 2 s ≥ pressedAt`
   (`pagePressedTooEarly`), otherwise `invalid_proof` with the failure `too_early`;
4. the token was not used before. Its `jti` is remembered until the token runs out.

A token that fails 1, 2 or 4 is answered with `conflict`; the page then shows itself again. The
`jti` goes into the proof as `page`. The page's script ignores clicks that the browser does not
mark as trusted. This ties a consent to a page view and makes it single-use. It does not prove a
person: a script that runs on the site's origin can open the page and read the token.

**Changing a choice.** What a party declined or withdrew is not asked again for the same
policy version. The party can still allow it. The middleware's policy page shows a control for
every optional declaration the party could consent to and has not allowed: what it declined or
withdrew, and what the signal refuses (§8). The control opens the consent page with
`switch=<declaration>`. That page offers and presents exactly this declaration, unselected; the
choice is a consent record like any other, with its proof. A declaration the party cannot
consent to, or has allowed already, is not offered this way. What is allowed is taken back with
a withdrawal.

The middleware also shows the identity merge prompt (§7) and offers a permanent link to the
privacy portal.

### Cookies and storage

Every cookie name must match a cookie pattern of a declaration the party is entitled to.
`cookieDecision` and `storageDecision` decide a name:

| Decision       | When                                                              | Effect                      |
| -------------- | ----------------------------------------------------------------- | --------------------------- |
| `own`          | One of the middleware's three cookies, by its exact name          | Kept                        |
| `allowed`      | A pattern of a declaration that is entitled on this path matches  | Kept                        |
| `outside_zone` | Only a declaration that is entitled elsewhere on the site matches | Removed here; not expired   |
| `blocked`      | Patterns match, but of no entitled declaration                    | Removed; a finding          |
| `unknown`      | No pattern matches                                                | Removed; a finding, flagged |

**Zones.** The decisions take the declarations the party is entitled to **for the request's
path** (§8), so the cookies, storage keys, scripts and hosts of a declaration with zones are
permitted only inside its zones. The optional last argument, `elsewhere`, lists what the party is
entitled to with zones left aside (`entitledAnywhere`); it tells `outside_zone` from `blocked`.
A cookie the browser sends on a path outside its zone is kept from the app and stays in the
browser: that is no finding. A write outside the zone (a `Set-Cookie`, a write by a script, a
script tag, a host) is refused and is a finding with the decision `outside_zone`.

Only the six exact names of "Names" are the middleware's own (`isOwnCookie`). A name that merely
starts with `consentedge` is decided by the declarations like any other. The page script's allow
list holds no pattern for the middleware's cookies: they are `HttpOnly` and no script writes
them.

Where several patterns match, any entitled declaration allows the name. The decision names the
declaration with the most specific pattern; ties go to the lower ID.

The middleware applies the decision to `Set-Cookie` headers of the app, to the cookies of
requests it forwards, and, through the page script, to writes to `document.cookie` and to local
storage. The documents the app serves for the middleware (`PRIVACY.md`, `routes.json`, the
identity path) are passed on without any `Set-Cookie` and without the contract headers; a
protocol switch (status 101) is passed on with its headers filtered in the same way.

**Removing a cookie** is always allowed, whatever the name. `removesCookie` says what a removal
is: the last `Max-Age` attribute decides, and it removes when it is an integer that is zero or
negative; without a `Max-Age`, the last `Expires` decides, and it removes when it is a date that
is not in the future. Anything else sets a cookie and is decided by name. The middleware does
not pass the app's value on for a name that is not allowed: it writes the removal itself, as
`name=; Max-Age=0` with the `Path` and `Domain` the app gave.

**Expiry** follows from the entitlements alone, with zones left aside: `expiryScope` takes the
declarations the party is entitled to anywhere on the site (`entitledAnywhere`), so leaving a
zone expires nothing. It says what goes: every cookie the
request carried, and every storage key, whose decision is `blocked`. So one rule covers a
withdrawal, a decline after a grant, a declaration that lost its dependency, an expired or
outdated grant, and a declaration the signal refuses. It takes effect on the first response
after the entitlement is gone; a withdrawal on the middleware's policy page expires the cookies
on its own response. The page script gets the patterns of every declaration the party is not
entitled to, and removes matching cookies and storage keys that nothing entitled allows. The
middleware does not know the `Path` and `Domain` a cookie was set with, so it expires the name
for the host and each parent domain, and for `/` and each prefix of the requested path. A name
no declaration covers is not expired: it is removed from the request and flagged. An erasure
request removes everything, the middleware's own cookies included.

### Scripts and hosts

`scriptDecision` decides a script tag:

1. A tag with `data-consentedge-declaration` is allowed exactly when the party is entitled to
   that declaration on this path. This is how an inline script is tied to a declaration.
2. An inline script without the attribute is allowed.
3. A script with `src` is decided by the script patterns, like a cookie name.

A script tag that is not allowed is removed from the HTML. `hostDecision` decides a host by the
host patterns and by the hosts of the script patterns. Both know `outside_zone` as cookies do.
The Content-Security-Policy below is computed from the declarations entitled on the request's
path, so the hosts of a declaration with zones are open only inside its zones.

`computeCsp` computes the `Content-Security-Policy` of a response from the consent state, so
that the browser also blocks what scripts inject at run time:

| Directive     | Sources                                                                               |
| ------------- | ------------------------------------------------------------------------------------- |
| `default-src` | `'self' data: blob:`, the host patterns and script hosts of the entitled declarations |
| `script-src`  | `'self'`, then `'nonce-<nonce>'` or `'unsafe-inline'`, then the script hosts          |
| `style-src`   | `'self' 'unsafe-inline'`, the same hosts as `default-src`                             |
| `report-uri`  | The middleware's report path                                                          |
| `report-to`   | `consentedge`, named by the `Reporting-Endpoints` header                              |

- The mode is per site. A site starts in `report-only`
  (`Content-Security-Policy-Report-Only`) and is switched to `enforce`
  (`Content-Security-Policy`) when its declarations are complete.
- The path of a script pattern is not part of the header; it is applied to script tags.
- Lists are sorted, so equal states give equal headers.

**Report intake.** `parseCspReport` reads both forms browsers send (`application/csp-report`
and `application/reports+json`) and keeps
`{ directive, host?, path?, keyword?, page, enforced }`: the directive, the blocked host, the
path of a blocked script, and the path of the page. Query strings, the referrer and script
samples are dropped. The middleware forwards violations to core in batches.

### Findings

Every violation is a **finding** and is tracked in the admin dashboard.

```
Finding = { kind: "cookie" | "storage" | "script" | "host",
            decision: "unknown" | "blocked" | "outside_zone",
            name?,                     the cookie name, the storage key, or a script's path
            pattern?, declaration?,    for "blocked" and "outside_zone": what covers it
            host?,                     the script's or connection's host
            where: { path, source, directive? },
            count, seenAt }
```

`source` is `set_cookie`, `request_cookie`, `document_cookie`, `local_storage`, `html` or `csp`.
A finding names no party and no cookie value. It carries what a lookup in a catalogue of
declaration templates needs: kind, name or pattern, host, and where it was seen.

**Unverified reports.** A finding of source `csp`, and every Content-Security-Policy violation,
is what a browser said. The middleware's report path takes such a report without a session, so
anybody can invent hosts and pages. Two bounds keep that from doing harm:

- The middleware drops a report that says it comes from another site, and each of its isolates
  passes on at most 300 violations a minute.
- Core keeps at most 2000 distinct rows per app of drift reports, of violations, and of findings
  of each source. Beyond that a report counts up what is known and adds nothing. So invented
  reports cannot push the middleware's own findings out: those are other sources. Rows that were
  not seen for 90 days are removed.

An administrator can list findings by source and dismiss all findings of a source at once.

### Deletion guidance

After a withdrawal or an erasure request the user is told what is left for them to do:
`deletionGuidance(declarations, scope)` lists every deletion rule of the method `user` (§3) of
the declarations concerned, each as `{ declaration, kind, pattern, text, link? }`, sorted.
`scope` is the list of the declarations withdrawn, or `"all"` for an erasure of everything. It
is taken from the policy version in force alone, so nobody has to ask the app:

- the middleware's policy page shows it on the page that follows a withdrawal or an erasure
  request made there;
- the privacy portal shows it after a withdrawal or an erasure request made there.

The guidance says what applies under the policy, whether or not data of this party went to the
target. The text is plain text and the link an `https:` URL; whoever makes HTML of them treats
them as untrusted.

## 13. Data paths and the route map

The static analysis in the app's repository builds **one data structure** of all data paths.

```
DataGraph = { v: 0, app,
  nodes: [ { kind: "input",  id, labels, at?, source, name?, sdk }
         | { kind: "step",   id, labels, at? }
         | { kind: "output", id, labels, at?, sink, target? } ],
  edges: [ { from, to } ],
  entries: [ { kind: "api" | "page",        method, path, inputs: [node ID], runs: [node ID] }
           | { kind: "queue" | "scheduled", at,           inputs: [node ID], runs: [node ID] } ] }
```

An **entry** is where the app's code starts to run. A request reaches an `api` or `page` entry,
named by method and path pattern. Nothing from outside reaches a `queue` or `scheduled` entry:
it is the Worker's queue consumer or scheduled job, named by `at`, the place where the handler
is given to the SDK. The **key** of an entry (`entryKey`) is `METHOD path` or `kind at`; a graph
has each key once.

| Member   | Meaning                                                                                                  |
| -------- | -------------------------------------------------------------------------------------------------------- |
| `labels` | The declarations the data at the node is labelled with, sorted                                           |
| `at`     | A file and a symbol, without line numbers, so that moving code is no difference                          |
| `source` | `body`, `query`, `params`, `headers`, `cookies`, `store`, `external`                                     |
| `sdk`    | Whether the input is read through the SDK                                                                |
| `sink`   | `response`, `store`, `host`, `cookie`, `storage`                                                         |
| `method` | `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`, or `ALL`                                     |
| `path`   | A route pattern: `/`, or segments of literal text, `:name` for one segment, and a final `*` for the rest |
| `inputs` | The input nodes the entry's code reads                                                                   |
| `runs`   | The steps and outputs the entry's code runs that none of its inputs leads to                             |

A step with one incoming edge transforms; with several it merges.

`runs` is for code that processes under a declaration without data from an input: a function
tied to a declaration that takes no argument, or a write of a plain value to a labelled store.
Such a node starts a path of its own, and the entry names it so that the path belongs to the
entry.

**An entry without inputs and without `runs` is no data path** (`isDataPath`). It is in the
graph, in the lock file and, if a request reaches it, in the route map, so that the middleware
knows the route. A difference of such an entry is not drift.

**Canonical form.** Nodes by ID; edges by `from` then `to`; request entries by path then method,
then the queue and scheduled entries by kind then `at`; labels, `inputs` and `runs` sorted, each
value once; equal edges once. The graph hash is the canonical hash of that. **hash**

**Lock file.** `consentedge.lock.json` in the repository holds
`{ v: 0, graph, declarations: [snapshot] }`: the graph and the declarations as they last agreed.
`formatLock` writes it with every object's members in RFC 8785 order, two spaces of indentation
and one final `LF`.

**Validity** (`validateGraph`), on every run:

| Code                                                                                                                | Rule                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `unlabelled`                                                                                                        | Every node has a label: every path is labelled                                                                                               |
| `unknown_label`                                                                                                     | Every label names a declaration                                                                                                              |
| `label_dropped`                                                                                                     | A node carries every label of the nodes that lead into it. Labels are consistent where paths merge, and a label cannot be dropped on the way |
| `input_around_sdk`                                                                                                  | No input is read around the SDK                                                                                                              |
| `outside_zone`                                                                                                      | No route can reach a declaration outside that declaration's zones                                                                            |
| `duplicate_node`, `unknown_node`, `self_edge`, `wrong_direction`, `duplicate_entry`, `unknown_input`, `unknown_run` | The structure is sound                                                                                                                       |

**Zones.** Code of a declaration with zones may run only on routes inside its zones.
`validateGraph` takes the declarations with their zones and checks every request entry: the
declarations it can reach (as in the route map, below) against `routeWithinZones(path, zones)`.
A route lies inside zones when every path its pattern matches is matched by one of the zone
patterns. That is decided exactly, not by comparing prefixes: `/portal/:id` lies inside
`/portal/*`; `/portal/*` does not lie inside `/portal/a*`; `/:section` lies inside no zone but
`/*`. `routeZoneIssues(routes, declarations)` does the same for the routes of a route map; the
middleware reports what it finds there as drift (`route_outside_zone`, §12). Queue and scheduled
entries are not checked: no request reaches them, so they are on no path. `validateGraph` given
declaration IDs alone knows no zones and checks none.

The graph holds the labels a node ends up with, not which of them is the node's own. So one
rule of validity is checked where the graph is built, by the analyzer: code, a store or a host
of a declaration takes only data of that declaration and of the declarations it depends on.
Data with another label that flows into it is reported as `label_outside_reach`, and the
repository is not valid. A step without a declaration of its own and a response may merge any
labels.

**Change detection is the structural difference.** `diffGraph(stored, current)` compares nodes
by ID, edges by their ends and entries by key, and lists every element that was added, removed
or changed, with the **nodes** it concerns, before and after (the node itself, both ends of an
edge, the `inputs` and `runs` of an entry), and the declarations it **touches**: the labels of
those nodes. It knows nothing else.

**Drift** is any difference not matched by a corresponding difference in the declarations.
`detectDrift(graphDiff, declarationDiff)` applies one rule to every difference:

0. A difference that concerns no node is no data path and never drift. Only an entry without
   inputs and without `runs`, before and after, is such a difference.
1. Any other difference that touches no declaration is drift (`unlabelled`).
2. For each declaration it touches: drift if neither policy has it (`unknown_declaration`),
   drift if the declaration did not change (`declaration_unchanged`), matched otherwise.
3. What it weighs follows from what it touches: a removal is `editorial`; anything else is
   `breaking` where it touches an optional declaration, an unknown one or none, and `additive`
   where it touches a required one.
4. A matched difference that weighs `breaking` needs the declaration's change to be breaking.
   Where it is less, the declaration is listed in `raise`: the analyzer raises its revision.

`declarationDiff` is the result of `compareDeclarations` between the lock's declarations and the
current ones (§5). A revision raised this way is all core sees of the change of the data path:
the declaration may be the same otherwise, and core accepts that (§5).

### Route map

`routeMap(graph)` projects the graph onto its request entries. Queue and scheduled entries are
not in it: no request reaches them. `graph` is the hash of the whole graph, the one in the lock
file. The app serves the result next to its `PRIVACY.md` (§12).

```
RouteMap = { v: 0, app, graph: <graph hash>,
  routes: [ { kind, method, path,
              inputs: [ { id, source, name?, declarations } ],
              declarations } ] }           sorted by path, then method
```

The declarations an input can reach are the labels of the input and of every node reachable from
it along the edges. A route's `declarations` are the union over its inputs and over what can be
reached the same way from the nodes it `runs`. So a declaration whose code runs in a route's
handler belongs to the route, also when no input leads into that code. A route that is no data
path has no declarations.

`declarationsForRequest(routeMap, method, path)`:

- The path is normalised first (`normalizeRequestPath`): it is taken up to `?` or `#`; in every
  segment a percent escape of a character that route patterns write as literal text (letters,
  digits and `. _ ~ ! $ & ' ( ) + , ; = @ -`) becomes the character; every other escape stays,
  with upper-case hex digits, so `%2F` and `%25` are never decoded; any other character is
  escaped. A path with a `%` that is not followed by two hex digits does not normalise. The
  middleware refuses it with `invalid_request` and forwards the normalised path, so the map and
  the app's router read one spelling.
- One final `/` is ignored.
- A pattern matches when every segment matches: literal text the equal segment, `:name` any one
  segment, a final `*` the rest of the path, also when nothing is left.
- `ALL` matches every method. A `HEAD` request matches `GET` entries.
- The most specific route wins: segment by segment, literal before parameter before wildcard;
  then the exact method before `GET` for `HEAD` before `ALL`.
- No match: `undefined`. The map does not know the request (`route_unmapped`).

**Declaration IDs as a type.** `DeclarationIdOf<T>` is the union of the declaration IDs of a
build's `as const` data: of `{ declarations: [{ id: "a" }, …] }`, of a list of declarations, or
of a list of IDs. The SDK's `declaration(id)` takes its ID type from it.

## 14. Versioning

- The protocol version is the integer in `v` of policies, policy versions, events, proofs,
  graphs, route maps and webhooks and in the `Consentedge-Protocol` header. It is `0`.
- Version 0 makes no compatibility promise. A change that alters an ID or a digest invalidates
  stored records and needs a migration plan before it is made.
- Because hashed objects are strict (§1), every party must know a new member before any party
  sends it: release the schema package first, deploy core, then the middleware and the apps.
- Additions to unhashed shapes (responses, webhooks, problem extensions, token claims) are
  compatible: receivers ignore members they do not know. Removing or renaming a member is not.
- consentedge's own section has its own version (§4). The regional rules name the version of
  the package they were generated from.

## Glossary

| Term             | Meaning                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------- |
| Actor            | The person who performed an act. Always a person subject                                          |
| Ask-again lead   | How long before the expiry of a consent the party is asked again. One per site                    |
| App              | A site or product covered by a deployment, known by its slug                                      |
| Authority        | The scopes an actor holds for a party, as the app asserts them                                    |
| Block            | The text of one declaration: what the user reads and consents to                                  |
| Category         | A group of declarations. One of five base categories, or one that behaves like a base category    |
| Consent version  | A counter per party: the number of its consent, withdrawal and merge records                      |
| Core             | The Worker that holds a deployment's records and policy versions                                  |
| Data item        | A named piece of data, such as `contact.email`                                                    |
| Data owner       | Whose data a declaration handles: a `person`, an `organisation`, or `public`. Exactly one         |
| Declaration      | The unit of consent: an ID, a definition and a text block. Called "purpose" in earlier versions   |
| Deletion task    | A holding whose deletion is a manual step for the privacy contact                                 |
| Deployment       | One installation of core, run by one deployer for one or more apps                                |
| Drift            | A difference in the data paths that no difference in the declarations matches                     |
| Entitlement      | The decision that a declaration may run for a party now                                           |
| Event            | An immutable record of one act                                                                    |
| Finding          | A cookie, storage key, script or host that the declarations do not allow                          |
| Gate             | The origin name of the middleware in records, and its name in the code                            |
| Grant            | The current state of one party for one declaration, computed from events                          |
| Holding          | The SDK's note that labelled data of a party is at a host or in a store. Never the value          |
| Jurisdiction     | Where a visitor is, with the regional rule for the place; and the places a declaration applies to |
| Middleware       | The Worker in front of a site that serves the consent page and enforces consent                   |
| Operation        | What a declaration does with a data item: `collect`, `store`, `use`, `share`                      |
| Party            | A person or an organisation, named by the app's opaque ID, or an anonymous visitor                |
| Policy           | The content of a `PRIVACY.md`: free text and declarations                                         |
| Policy version   | One content of an app's policy, with its number, hashes and lifecycle                             |
| Privacy contact  | The administrator who approves policy versions                                                    |
| Proof of consent | The interaction on the page that asked, kept beside the consent record                            |
| Receipt          | The middleware's signature over a consent record                                                  |
| Request          | A data-subject request: export or erasure                                                         |
| Revision         | A counter on a declaration. A grant is valid for one revision; raising it asks the parties again  |
| Route map        | Every endpoint and page of an app with the declarations it can reach                              |
| Skew window      | The time within which a grant after a withdrawal does not count                                   |
| Subject          | A party as records name it: a device, a person or an organisation                                 |
| Tier             | The weight of a change: `editorial`, `additive`, `breaking`                                       |
| Validity         | How long a consent lasts: its hard expiry. One per site                                           |
| Zone             | Paths of the site on which a declaration is active                                                |

## Test vectors

`h(x)` is `sha256:` followed by the hex digit `x` 64 times. The tests of the schema package
check these values; they were computed with a separate implementation.

| Input                                                                                                     | Result                                                                    |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Canonical hash of `{}`                                                                                    | `sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a` |
| Hash of the empty string (empty bucket)                                                                   | `sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| Block hash of `"Wir nutzen KI.\n\nZeile zweié"`                                                           | `sha256:25d51d567d72b333087de7fdf05067f089355b2b75382622942331f7fad1326e` |
| Subject digest of `[h(a)]`                                                                                | `sha256:9f447b1b473d359884f2b8541a1ad0b7d194ed59b79e8eee48047ec4830564fd` |
| Subject digest of `[h(b), h(a)]`                                                                          | `sha256:cb6e5d6424eb09d95d48672779cf707c2500440d8775f27db011b948086bb9c2` |
| Bucket of `person:example/8841`, `org:example/inst_5512`, `device:sub_3kTm`                               | 177, 79, 249                                                              |
| Bucket digest of `person:example/8841` with events `h(a)`, `h(b)` and `org:example/inst_5512` with `h(a)` | `sha256:ff3174e6a49b51a7364651de77fbb0d3e0e067054ed345d8396c0204e89609fa` |
| Root of 256 empty buckets                                                                                 | `sha256:9166145287acc1d78ecd4799d341106e83e43643f3a3e583f3c953d09c8276eb` |
| Root for the two subjects above plus `device:sub_3kTm` with `h(c)`                                        | `sha256:4482674eb33958c66378b4bd2ed5be5ccc511a42434fb7508df5e744e7e8d0b1` |

**The example policy of §3.**

| Hash                                         | Result                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------- |
| Block hash of the free text before `account` | `sha256:80fae873a4817051dc97d1862fa1ce2b79267fa3f6f1435b1862eb84b8744598` |
| Block hash of `account`                      | `sha256:8eb0c9d751ca2e6246513f78d3f2b315e9e9f4379967b0ee6341723ee01e2d76` |
| Definition hash of `account`                 | `sha256:18f703e4c9f721016f5ad056e863a834cdb63a813ae31c6ed94f6fda0856c09d` |
| Block hash of `performance-tracking`         | `sha256:c8c1326490eee31a201b557e329bbbe6d5b70ad6f7c53398d31854b7b2b78344` |
| Definition hash of `performance-tracking`    | `sha256:f92f5c40e9441d515c4f1e60f738179c382fdca2eb7d79da6b93ee015ec7aa97` |
| Root                                         | `sha256:d0ee670c63b579513c7b2952d0904e1cb36f6c27704fe39ab8e3505aecc2cf83` |

The canonical definition of `account` is this line:

```
{"category":"necessary","cookies":["session"],"data":{"account.email":["collect","store","use"]},"deletion":[],"dependsOn":[],"hosts":[],"id":"account","jurisdiction":[],"optional":false,"owner":"person","recipients":[],"retention":"P2Y","revision":1,"scripts":[],"storage":[],"zones":[]}
```

The deletion rule of `performance-tracking` is in its canonical definition as
`{"how":"user","kind":"host","link":"https://privacy.analytics.example/delete","pattern":"*.analytics.example","text":"Sign in at Example Analytics and delete your visitor profile."}`.

**A consent record.** Its canonical form is the following line, with `h(a)`, `h(e)`, `h(5)` and
`h(6)` written out:

```
{"actor":"person:example/8841","app":"example","authority":["consent.manage"],"context":{"gpc":false,"locale":"de","region":"DE"},"granted":["performance-tracking"],"occurredAt":"2026-11-28T17:00:00.000Z","offered":{"newsletter":{"block":"h(5)","revision":1},"performance-tracking":{"block":"h(6)","revision":2}},"origin":"gate","policy":"h(e)","presented":["newsletter","performance-tracking"],"proof":"h(a)","subject":"person:example/8841","type":"consent","v":0,"version":3}
```

Its ID is `sha256:b37edb2aab800067a7e78704e9116f09d26c768f948c163f379a14906de2e993`.

**A proof of consent.**

```
{ "v": 0, "surface": "consent_page",
  "trace": "s400,0,600;m250,300,880;m16,310,900;d120,312,905;u85,312,905", "dropped": 0,
  "summary": { "durationMs": 871, "samples": 5, "pointerMoves": 2, "touchMoves": 0,
               "scrolls": 1, "keys": 0, "longestGapMs": 400, "maxScrollY": 600,
               "inputs": ["pointer"] },
  "viewport": { "width": 1280, "height": 720 }, "policyEnd": 1200, "endReached": true,
  "button": { "id": "allow_selected", "text": "Allow selected",
              "rect": { "x": 280, "y": 890, "width": 160, "height": 40 } },
  "activation": "pointer", "landing": { "x": 312, "y": 905 }, "pressedAt": 871,
  "page": "0123456789abcdef0123456789abcdef" }
```

It verifies: the landing point (312, 905) lies within the button (280 to 440, 890 to 930), and
600 + 720 ≥ 1200. Its hash is
`sha256:39b551eb84b8db27a0651fdee093f95faff21f4f4d0e9faf89aa3f123f3a04b5`.
