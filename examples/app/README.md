# Example app: a shop behind consentedge

A small Cloudflare Worker that shows the whole integration of an app with consentedge: the
`PRIVACY.md` it owns, the files the CLI generates from it, and the SDK in its request paths. It
runs behind the middleware (`workers/gate`), which serves the consent page and decides every
request before the app sees it. Use it as the template for your own app.

The end-to-end tests of the repository are here too: the app behind the real middleware and the
real core, in a browser.

## What the shop declares

[`PRIVACY.md`](PRIVACY.md) is the policy. Each declaration is a block of it:

| Declaration       | Kind                                    | What it shows                                                 |
| ----------------- | --------------------------------------- | ------------------------------------------------------------- |
| `account`         | required                                | The session cookie; sign-in                                   |
| `preferences`     | optional, category `functionality`      | A cookie, a local-storage key and an inline script            |
| `analytics`       | optional, the app's category `insights` | A script file, a host, cookie and storage patterns, retention |
| `recommendations` | optional, depends on `analytics`        | A dependency; the decorator form                              |
| `loyalty`         | optional, jurisdiction `EU, GB`         | A declaration that exists only in some places                 |
| `team`            | optional, owned by the organisation     | Decided by an authorised representative for all members       |

The text around the blocks uses a template variable (`{{controller.name}}`) and a conditional
block by jurisdiction (`{{#if jurisdiction EU, GB}}`). consentedge fills both when it serves an
approved version. The app never fills them, and no contact detail is in the repository.

## The integration, step by step

### 1. Write `PRIVACY.md` and generate from it

```sh
pnpm privacy:update   # consentedge update
pnpm privacy:check    # consentedge check
```

`consentedge update` reads `PRIVACY.md` and the source code and writes three files, all checked
in:

| File                                                   | Content                                                   |
| ------------------------------------------------------ | --------------------------------------------------------- |
| [`consentedge.lock.json`](consentedge.lock.json)       | The data paths of the app as one graph                    |
| [`routes.json`](routes.json)                           | The route map: each route and the declarations it reaches |
| [`src/consentedge.build.ts`](src/consentedge.build.ts) | The module the SDK is given: declarations, policy, routes |

`consentedge check` fails when the data paths changed and the declarations did not, when a
breaking change did not raise a revision, or when one of the three files is stale. `pnpm test`
runs it. No command talks to a server.

### 2. Wrap the Worker

[`src/index.ts`](src/index.ts) is the whole setup: `withConsentedge` gets the build module, the
app's D1 database, core's URL, the app's signing key, the site's origin, the session callback,
the features and the stores. It serves `PRIVACY.md`, the route map, the identity path and the
app's key set by itself, and states on every response which declarations the request processed.

The Worker needs the `nodejs_compat` flag: the SDK carries the party of a request in an
`AsyncLocalStorage`.

### 3. Say who is signed in

[`src/session.ts`](src/session.ts) holds the shop's own session: a random token in the cookie
`session`. `readSession` is the SDK's `session` callback. It is the one place that reads the
request by itself.

At sign-in the handler calls `identify(...)`, inside declaration code. The SDK then adds the
identity assertion to the response, and the middleware knows from the next request on who the
party is. When the visitor made choices before, the middleware asks core to merge them into the
account.

A session with an `organisation` makes the organisation the party. Only a representative
(`authority: ["consent.manage"]`) is asked for the organisation's consent.

### 4. Read inputs through the SDK, and tie code to declarations

[`src/routes.ts`](src/routes.ts) reads every input with a label:
`readBody("analytics", ViewSchema)`, `readCookie("preferences", "theme")`,
`readQuery("analytics", "seen")`, `readParam("account", "id", …)`.

[`src/features.ts`](src/features.ts) has the code that works with the data, in both forms:

```ts
// A wrapper of a plain function.
export const countView = declaration("analytics")((view: View, browser: string | null) => ({
  path: view.path,
  known: browser !== null,
}));

// A decorator on a class method.
export class Recommender {
  @declaration("recommendations")
  async suggest(
    seen: Labelled<string | null, "analytics">,
  ): StepResult<string[], "analytics" | "recommendations"> {
    const path = open(seen);
    return label(PRODUCTS.filter((product) => product.path !== path).map(({ name }) => name));
  }
}
```

Such code runs only for a party that is entitled to the declaration. Otherwise the result is a
`Refused`, and `respondRefused` answers with the problem the middleware would give. A declaration
ID that is not in `PRIVACY.md` does not compile.

Handlers do not check consent for the route. The middleware does that before it forwards.

### 5. Keep labelled data in labelled stores

[`src/stores.ts`](src/stores.ts) declares each table with the declaration of every column. A
write is refused without consent. When a customer withdraws, and when a retention runs out, the
SDK deletes by these labels: the shop has no deletion code. The end-to-end suite does not check
that deletion behind the real middleware and core; the SDK's own tests do. The tables themselves
are created by [`migrations/`](migrations).

### 6. Leave features out up front

`consentToFeature("suggestions")` answers for the party of the request. The home page uses it to
leave the list of suggestions out. `userConsentToFeature(user, feature)` answers for any customer
by the shop's opaque ID, from the app's own copy of the records
(`GET /api/users/:id/features`).

### 7. Cookies, storage and scripts

The app sets cookies and writes script tags as any app does ([`src/pages.ts`](src/pages.ts),
[`src/assets.ts`](src/assets.ts)). The middleware lets through what a declaration the party
consented to lists, by pattern. An inline script names its declaration with
`data-consentedge-declaration`.

The home page also sets a cookie (`legacy_tracker`) and loads a script
(`cdn.undeclared.example`) that no declaration lists. The middleware removes both and reports
them. They are there to show that.

### 8. Deploy

1. Deploy core, and name the privacy contact in its admin dashboard.
2. Make the app's signing key (an Ed25519 private JWK) and store it as the secret `SIGNING_KEY`.
   Set `CORE_URL` and `SITE_ORIGIN` in `wrangler.jsonc`.
3. Register the app in core's admin dashboard: its slug (`example`), its key set
   (`https://<site>/.well-known/jwks.json`), the base URL of its endpoints
   (`https://<site>/consentedge`) and the site's origin.
4. Deploy the middleware on the site's routes with `APP=example` and `CORE_URL`.
5. Open the site once. The middleware reads `PRIVACY.md` and hands it to core, which keeps it as
   a pending version. The privacy contact approves it in the admin dashboard, with a value for
   every template variable. From then on visitors are asked.

### 9. Change the policy by pull request

Change `PRIVACY.md` or the code, run `pnpm privacy:update`, and merge. After the deployment the
middleware hands the new content to core. The version in force stays in force until the privacy
contact approves the new one. Then every visitor is asked again.

## What to know when you copy this

- **Hono answers 500 for a thrown error.** The SDK turns an input that does not fit its schema
  into a 400 problem, so `src/routes.ts` passes errors on with `app.onError`.
- **Write the session before `identify`.** A write is checked for the party of the request. At
  sign-in that is still the visitor the middleware let through; after `identify` it is the
  customer, about whom the app may know nothing yet.
- **The sign-in is a stub.** `POST /session` takes the customer number as given.
- **The back-office route is open.** `GET /api/users/:id/features` shows the consent query. A
  real app puts it behind its own authorisation.

## Routes

| Route                            | Declarations (beside `account`) | What it does                                  |
| -------------------------------- | ------------------------------- | --------------------------------------------- |
| `GET /`                          | none                            | The home page                                 |
| `GET /assets/stats.js`           | none                            | The statistics script                         |
| `POST /session`                  | none                            | Stub sign-in: `user`, `organisation?`         |
| `POST /session/end`              | none                            | Sign-out                                      |
| `GET /api/me`                    | none                            | Who is signed in; which features may run      |
| `GET /api/preferences`           | `preferences`                   | The theme the browser keeps                   |
| `POST /api/views`                | `analytics`                     | Counts a page view                            |
| `GET /api/recommendations`       | `analytics`, `recommendations`  | Suggestions from the page the visitor opened  |
| `POST /api/loyalty`              | `loyalty`                       | Joins the loyalty programme                   |
| `GET`, `POST /api/team/wishlist` | `team`                          | The organisation's wish list                  |
| `GET /api/users/:id/features`    | none                            | The consent state of a customer, by opaque ID |

Every route lists `account`, a required declaration: the session is read on every request, and
the shop keeps it under `account` (the `identity` option in [`src/index.ts`](src/index.ts)). A
request that shows or uses the customer number states `account` in `Consentedge-Processed`.

Handlers do not check consent for the route. The middleware does that before it forwards.

### 5. Keep labelled data in labelled stores

[`src/stores.ts`](src/stores.ts) declares each table with the declaration of every column. A
write is refused without consent. When a customer withdraws, and when a retention runs out, the
SDK deletes by these labels: the shop has no deletion code. The end-to-end suite does not check
that deletion behind the real middleware and core; the SDK's own tests do. The tables themselves
are created by [`migrations/`](migrations).

### 6. Leave features out up front

`consentToFeature("suggestions")` answers for the party of the request. The home page uses it to
leave the list of suggestions out. `userConsentToFeature(user, feature)` answers for any customer
by the shop's opaque ID, from the app's own copy of the records
(`GET /api/users/:id/features`).

### 7. Cookies, storage and scripts

The app sets cookies and writes script tags as any app does ([`src/pages.ts`](src/pages.ts),
[`src/assets.ts`](src/assets.ts)). The middleware lets through what a declaration the party
consented to lists, by pattern. An inline script names its declaration with
`data-consentedge-declaration`.

The home page also sets a cookie (`legacy_tracker`) and loads a script
(`cdn.undeclared.example`) that no declaration lists. The middleware removes both and reports
them. They are there to show that.

### 8. Deploy

1. Deploy core, and name the privacy contact in its admin dashboard.
2. Make the app's signing key (an Ed25519 private JWK) and store it as the secret `SIGNING_KEY`.
   Set `CORE_URL` and `SITE_ORIGIN` in `wrangler.jsonc`.
3. Register the app in core's admin dashboard: its slug (`example`), its key set
   (`https://<site>/.well-known/jwks.json`), the base URL of its endpoints
   (`https://<site>/consentedge`) and the site's origin.
4. Deploy the middleware on the site's routes with `APP=example` and `CORE_URL`.
5. Open the site once. The middleware reads `PRIVACY.md` and hands it to core, which keeps it as
   a pending version. The privacy contact approves it in the admin dashboard, with a value for
   every template variable. From then on visitors are asked.

### 9. Change the policy by pull request

Change `PRIVACY.md` or the code, run `pnpm privacy:update`, and merge. After the deployment the
middleware hands the new content to core. The version in force stays in force until the privacy
contact approves the new one. Then every visitor is asked again.

## What to know when you copy this

- **Hono answers 500 for a thrown error.** The SDK turns an input that does not fit its schema
  into a 400 problem, so `src/routes.ts` passes errors on with `app.onError`.
- **Write the session before `identify`.** A write is checked for the party of the request. At
  sign-in that is still the visitor the middleware let through; after `identify` it is the
  customer, about whom the app may know nothing yet.
- **The sign-in is a stub.** `POST /session` takes the customer number as given.
- **The back-office route is open.** `GET /api/users/:id/features` shows the consent query. A
  real app puts it behind its own authorisation.

## Routes

| Route                            | Declarations                   | What it does                                  |
| -------------------------------- | ------------------------------ | --------------------------------------------- |
| `GET /`                          | none                           | The home page                                 |
| `GET /assets/stats.js`           | none                           | The statistics script                         |
| `POST /session`                  | `account`                      | Stub sign-in: `user`, `organisation?`         |
| `POST /session/end`              | none                           | Sign-out                                      |
| `GET /api/me`                    | none                           | Who is signed in; which features may run      |
| `GET /api/preferences`           | `preferences`                  | The theme the browser keeps                   |
| `POST /api/views`                | `analytics`                    | Counts a page view                            |
| `GET /api/recommendations`       | `analytics`, `recommendations` | Suggestions from the page the visitor opened  |
| `POST /api/loyalty`              | `loyalty`                      | Joins the loyalty programme                   |
| `GET`, `POST /api/team/wishlist` | `team`                         | The organisation's wish list                  |
| `GET /api/users/:id/features`    | `account`                      | The consent state of a customer, by opaque ID |

## Commands

```sh
pnpm dev              # applies the migrations, then wrangler dev; needs SIGNING_KEY in .dev.vars
pnpm privacy:update   # consentedge update, then formats the generated files
pnpm privacy:check    # consentedge check
pnpm typecheck
pnpm test             # consentedge check, then the Worker alone in workerd
pnpm test:e2e         # the whole system in a browser; see below
```

## Tests

- [`test/app.test.ts`](test/app.test.ts) runs the Worker in workerd with its real local D1
  database. There is no middleware and no core: the tests sign the consent header as the
  middleware does.
- [`e2e/`](e2e) starts core, the middleware and this app, each under `wrangler dev` with real
  local bindings and fresh keys, and drives them with Playwright in Chromium and with the real
  `consentedge` CLI. Only the admin sign-in is a stand-in (`e2e/support/idp.ts`). The app runs
  from a working copy in a temporary directory, so a test can change `PRIVACY.md` and run the
  CLI as a developer would.

| File                 | What it covers                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------- |
| `01-policy`          | `PRIVACY.md` observed, kept as a pending version, approved in the admin dashboard         |
| `02-consent`         | The consent page: unselected boxes, the three buttons, proof and receipt stored in core   |
| `03-enforcement`     | API requests with and without consent; the processed header; undeclared cookie and script |
| `04-withdrawal`      | A withdrawal expires cookies and storage at once; no second question for a version        |
| `05-identity`        | Merge at sign-in, the conflict prompt, the consent query, an organisation's declaration   |
| `06-policy-change`   | A changed `PRIVACY.md`: the CLI, a pending version beside the one in force, asking again  |
| `07-proof-and-drift` | The proof in the admin dashboard; a build deployed without the CLI reported as drift      |

The suite uses the ports 8795 to 8798 (`E2E_CORE_PORT`, `E2E_IDP_PORT`, `E2E_SITE_PORT`,
`E2E_APP_PORT` move them) and takes about three minutes. The visitor's place is fixed to Germany
for the run. The middleware runs with `CACHE_SECONDS=2`, so a change at core is seen within
seconds.

## Layout

| Path                            | What                                      |
| ------------------------------- | ----------------------------------------- |
| `PRIVACY.md`                    | The policy with its declarations          |
| `consentedge.lock.json`         | Generated: the data graph                 |
| `routes.json`                   | Generated: the route map                  |
| `src/consentedge.build.ts`      | Generated: the build module               |
| `src/index.ts`                  | `withConsentedge`                         |
| `src/routes.ts`                 | The routes                                |
| `src/features.ts`               | Declaration code, features, input schemas |
| `src/stores.ts`                 | Labelled tables                           |
| `src/session.ts`                | The shop's session                        |
| `src/pages.ts`, `src/assets.ts` | The home page and its scripts             |
| `migrations/`                   | The shop's own tables                     |
