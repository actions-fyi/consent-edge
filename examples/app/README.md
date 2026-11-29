# Example app: a shop integrated with consentedge

A small Cloudflare Worker that shows the whole integration of an app with a consentedge
deployment: declarations in the repository, the generated module, the SDK in the request paths,
the endpoints core calls, and the background work. Use it as the template for your own app.

What the shop does:

| Feature          | Purpose            | Permitted by                              | What it shows                                           |
| ---------------- | ------------------ | ----------------------------------------- | ------------------------------------------------------- |
| Customer account | `shop/account`     | contract: the customer accepts the terms  | A required purpose; acceptance prompt at sign-in        |
| Newsletter       | `shop/newsletter`  | consent                                   | An optional feature; deletion when consent is withdrawn |
| Usage statistics | `shop/usage-stats` | legitimate interest                       | Runs until the customer objects                         |
| Team notes       | `shop/team-notes`  | confidentiality terms the company accepts | An organisation's data; acceptance by its administrator |

The sign-in is a stub: `POST /sign-in` takes the user's word for who they are. Everything else is
what a real app does.

## The integration, step by step

### 1. Declare what the app does with data

Everything under [`privacy/`](privacy) is the source: one file per purpose
(`privacy/purposes/*.yaml`), the text shown to users for each (`privacy/sections/*.md`), where
data rests (`privacy/stores.yaml`) and which capability needs which purposes
(`privacy/features.yaml`). `consentedge init` writes a commented scaffold; the format is described
in the README of `@consentedge/cli`.

A purpose names its data items, what is done with each, how long they are kept, and the request
paths that serve it:

```yaml
# privacy/purposes/newsletter.yaml
class: personal
owner: person
instrument: consent
optional: true
revision: 1
data:
  contact.email: [use]
  newsletter.topics: [collect, store, use]
retention: P2Y
routes:
  - /newsletter
section: sections/newsletter.md
```

### 2. Build the generated module

```sh
pnpm privacy:build     # consentedge build
```

writes [`src/consentedge.generated.ts`](src/consentedge.generated.ts): the manifest compiled from
`privacy/` and the text of every section. It is checked in. `consentedge build --check` fails when
it is stale; `test-node/build.test.ts` runs that check with the tests, and the pull request
workflow that `consentedge init` writes runs it in CI.

### 3. Create the SDK

[`src/consent.ts`](src/consent.ts) creates the SDK once per isolate from the generated module, the
app's slug, core's URL, the app's signing key and the app's own D1 database. The SDK keeps its
tables in that database (prefix `consentedge_`) and creates them itself.

The SDK never touches the shop's tables. It calls back when data has to go or to be handed out:

| Option          | Called when                                          | The shop's answer                             |
| --------------- | ---------------------------------------------------- | --------------------------------------------- |
| `deletion`      | a customer withdrew consent or objected              | Deletes what is kept only for that purpose    |
| `retention`     | the scheduled sweep finds a purpose with a retention | Deletes what is older                         |
| `stores`        | an export or erasure request arrives                 | Exports or erases a subject's rows, per store |
| `deliverExport` | an export is ready                                   | Keeps it in D1 and returns a download link    |

### 4. Ask at sign-in

[`POST /sign-in`](src/index.ts) returns the pending prompts with the session: `pendingPrompts`
reads the shop's own database and lists what the customer has to be asked or shown.

| Prompt         | Meaning                                                            | The shop's route        |
| -------------- | ------------------------------------------------------------------ | ----------------------- |
| `acceptance`   | A document (terms) has to be accepted, for the first time or again | `POST /prompts/accept`  |
| `consent`      | A breaking change made an earlier consent invalid: ask again       | `POST /prompts/consent` |
| `announcement` | There is a new optional purpose; it stays off until switched on    | `POST /prompts/seen`    |
| `notice`       | A document has to be shown; no answer is needed                    | `POST /prompts/seen`    |

A prompt carries the section text from the build, so the shop shows exactly the published words.
An answer is recorded in the shop's database, takes effect at once and is sent to core in the
background.

### 5. Guard the features

Three checks, all answered from the shop's database, none of them calling core:

- **By declared route.** `ce.middleware({ subject })` lets a request through only if every purpose
  whose `routes` cover the path is on for the signed-in person. The shop mounts it on `/account`,
  `/newsletter` and `/page-views`.
- **By feature.** `ce.guard(person, { feature: "team-notes" }, { org })` for the company's notes:
  the check names the organisation the person acts within.
- **Before storing.** `ce.store("d1:newsletter").write({ subject, items: ["newsletter.topics"] }, …)`
  runs the statement only if the store and the data items are declared and one of their purposes
  is on for the subject. `ce.filterInput` drops request fields the route is not declared to
  collect (`PUT /account`).

A refused request gets a `403` problem document that names the purpose and the reason
(`consent_missing`, `terms_not_accepted`, `consent_withdrawn`, …), never the subject.

### 6. Link into the privacy centre

`GET /privacy-centre` returns `ce.dashboardUrl(…)`: the URL of core's user dashboard with an
identity token in its fragment, valid for five minutes and usable once. There the customer changes
choices, objects, reads every version of every document, and asks for an export or for erasure.
The token says who is signed in, for which organisation, and what the shop vouches they may do
(`authority`). The shop asserts `terms.accept` together with an organisation only for the
company's administrator, because core lets such a person accept documents for the company.

### 7. Mount the endpoints core calls

```ts
app.all("/consentedge/*", (c) =>
  consent(c.env).handler({ basePath: "/consentedge" })(c.req.raw, c.executionCtx),
);
```

serves the webhooks (`sync.poke`, `policy.published`, `request.created`), `POST /export`,
`POST /erase`, `GET /requests/{id}` and the app's public keys. The SDK verifies core's signature on
every call. When core tells the shop that a customer withdrew consent in the privacy centre, the
shop syncs, the feature is off, and the `deletion` callback of that purpose runs.

### 8. Run the background work

The `scheduled` handler calls `ce.scheduled()` every five minutes: it sends recorded events to
core, syncs with it, runs deletions that are owed, fulfils export and erasure requests and reports
them to core, and sweeps data past its retention. While core is unreachable all of this waits, and
every request path keeps working.

### 9. Register the app at core

In core's admin dashboard, under Apps, register the app's slug with

- the key set URL: `https://<the app>/consentedge/.well-known/jwks.json`,
- the base URL of its endpoints: `https://<the app>/consentedge`,
- the repository and ref whose CI may submit its manifests.

Make the app's signing key with `node scripts/generate-key.mjs` and store it as the secret
`APP_SIGNING_KEY`. Set `CORE_URL` and `PUBLIC_URL` in `wrangler.jsonc`, and `core:` in
`privacy/consentedge.yaml`.

### 10. Change the declarations by pull request

Change `privacy/`, set `tier` in `privacy/consentedge.yaml` to what the change is (editorial,
additive, breaking), run `pnpm privacy:build`, and open a pull request.

- `consentedge check` in the pull request compares with what core has published and fails when
  the declared tier is too low, or when a breaking change did not raise the purpose's `revision`.
- After the merge, `consentedge push` submits the manifest. Core creates pending policy versions.
- The privacy contact approves them in the admin dashboard. At the effective date core publishes
  them and tells the app.
- At the next sign-in the customer gets the prompt the tier calls for: nothing for an editorial
  change, an announcement for a new optional purpose, a new request for consent or acceptance
  after a breaking change.

## Routes

| Route                        | What it does                                                               |
| ---------------------------- | -------------------------------------------------------------------------- |
| `POST /sign-in`              | Stub sign-in: `{ user, org?, orgAdmin? }`. Answers a token and the prompts |
| `GET /prompts`               | The pending prompts                                                        |
| `POST /prompts/consent`      | `{ purpose, granted }`: grant or withdraw consent                          |
| `POST /prompts/accept`       | `{ document, for?: "me" \| "organisation" }`                               |
| `POST /prompts/seen`         | `{ purposes?, documents? }`: announcements and notices shown               |
| `GET /privacy-centre`        | The link into core's user dashboard                                        |
| `GET /my-data`               | What the shop holds about the customer, and what is on                     |
| `GET`, `PUT /account`        | The account (`shop/account`)                                               |
| `GET`, `PUT /newsletter`     | Newsletter topics (`shop/newsletter`)                                      |
| `POST /page-views`           | Counts a page view (`shop/usage-stats`)                                    |
| `GET`, `POST /team/notes`    | The company's notes (`shop/team-notes`)                                    |
| `GET /exports/:request?key=` | Download of a finished export                                              |
| `/consentedge/*`             | What core calls                                                            |

All routes but `/sign-in`, `/exports` and `/consentedge/*` want `Authorization: Bearer <token>`.

## Commands

```sh
pnpm dev             # wrangler dev; copy .dev.vars.example to .dev.vars first
pnpm privacy:build   # consentedge build
pnpm typecheck
pnpm test            # the Worker alone in workerd, and the build check
pnpm test:e2e        # the whole system; see below
```

## Tests

- `test/app.test.ts` runs the Worker in workerd with its real local D1 database and no core in
  reach: what the shop answers before it has ever synced.
- `test-node/build.test.ts` runs `consentedge build --check` and `consentedge check --no-base`.
- `e2e/` is the end-to-end suite of the repository. It starts core and this app under
  `wrangler dev` (real code in workerd, real local bindings, a fresh state directory per run),
  copies this app into a temporary working copy, and drives everything from outside: the real
  `consentedge` CLI as a process, the admin API, the shop's routes and core's user API. Only the
  two identity providers (admin sign-in and CI) are played, by a small HTTP server that publishes
  RS256 key sets and whose keys sign the tokens.
  - `e2e/v1.test.ts`: a first publication and an editorial, an additive and a breaking change
    from `check` and `push` to the prompt at sign-in; acceptance for a company; core stopped and
    started again; withdrawal and objection in the privacy centre; record export, export request
    and erasure requests.
  - `e2e/deploy.test.ts`: core's deploy step refuses without a database ID and passes
    `wrangler deploy --dry-run` with only `CONSENTEDGE_*` variables. Nothing is deployed.

  The suite needs the ports 8797 to 8799 (`E2E_APP_CORE_PORT`, `E2E_APP_PORT`,
  `E2E_APP_ISSUER_PORT` move them) and takes about a minute. `E2E_KEEP_STATE=1` keeps the state
  directory with both Workers' logs.

## Layout

| Path                           | What                                                      |
| ------------------------------ | --------------------------------------------------------- |
| `privacy/`                     | The declarations and section texts                        |
| `src/consentedge.generated.ts` | Built from `privacy/` by `consentedge build`. Do not edit |
| `src/consent.ts`               | The SDK and its callbacks                                 |
| `src/index.ts`                 | Routes and the scheduled handler                          |
| `src/data.ts`                  | The shop's own tables                                     |
| `src/session.ts`               | The sign-in stub                                          |
| `scripts/generate-key.mjs`     | Makes a signing key                                       |
