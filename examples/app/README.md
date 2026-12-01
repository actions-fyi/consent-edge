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
| `orders`          | required, zone `/account/*`             | Required for one part of the site only; shown without a box   |
| `order-updates`   | optional, zone `/account/*`             | Asked on entering the zone; two recipients and their deletion |

The account area (`/account`) is a **zone**. Its two declarations are active there and nowhere
else: the middleware asks for them when a party enters the zone, not on the home page, and
their code runs on routes under `/account` only. `consentedge check` fails when a route outside
the zone reaches one of them.

`order-updates` sends the customer number to two recipients the SDK cannot delete at. Its two
`deletion` lines say who deletes there:

```
deletion: host mail.example.net = manual "Remove the customer from the list for order updates at the mailer. The reference is the customer number."
deletion: host parcels.example.net = user "Sign in at the parcel service and delete your delivery profile there." https://parcels.example.net/privacy
```

`manual` is a step for the privacy contact: after a withdrawal or an erasure a deletion task
with these instructions appears in the admin dashboard. `user` is guidance for the customer:
the middleware's policy page and the privacy portal show the text and the link.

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
SDK deletes by these labels: the shop has no deletion code. The same holds for an erasure
request: core hands it to the app, and the SDK removes every labelled row of the customer. The
end-to-end suite checks both in the app's database, behind the real middleware and core. The
tables themselves are created by [`migrations/`](migrations).

### 6. Send labelled data out, with a reference

`sendUpdates` in [`src/features.ts`](src/features.ts) is code of `order-updates`. It calls
`outbound(url, init, { ref })` for the mailer and the parcel service. The host must be one of
the declaration's `hosts`. The SDK keeps a **holding** for each call: the customer, the
declaration, the host and the reference, never what was sent. The reference is what the
recipient knows the record by; here it is the customer number. A deletion task names it.

When the customer withdraws or asks for erasure, the SDK goes through the holdings. For the
mailer it sends core a deletion task and keeps the holding until the privacy contact has marked
the task done. For the parcel service it sends nothing: the customer is shown the guidance. An
erasure request is complete only when its task is done.

The mailer and the parcel service do not exist. `src/index.ts` gives the SDK an `outboundFetch`
that answers these requests itself. A real app leaves that option out.

The Worker has a cron trigger. The SDK's scheduled run sends what core has not taken yet
(records, deletion tasks), reads the site's two periods and tells core how many records wait.

The example does not use everything the SDK has: no key-value store, object store or queue,
no `withdraw()`, no `holdingsOf()` and no `userGuidance()`. A customer withdraws and asks for
erasure on the middleware's policy page. The account page links to core's privacy portal with
`portalUrl()`, which signs the customer in there; the middleware adds a plain link to the
portal to every page.

### 7. Leave features out up front

`consentToFeature("suggestions")` answers for the party of the request. The home page uses it to
leave the list of suggestions out. `userConsentToFeature(user, feature)` answers for any customer
by the shop's opaque ID, from the app's own copy of the records
(`GET /api/users/:id/features`).

### 8. Cookies, storage and scripts

The app sets cookies and writes script tags as any app does ([`src/pages.ts`](src/pages.ts),
[`src/assets.ts`](src/assets.ts)). The middleware lets through what a declaration the party
consented to lists, by pattern. An inline script names its declaration with
`data-consentedge-declaration`.

The home page also sets a cookie (`legacy_tracker`) and loads a script
(`cdn.undeclared.example`) that no declaration lists. The middleware removes both and reports
them. They are there to show that.

### 9. Deploy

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

### 10. Change the policy by pull request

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

| Route                             | Declarations (beside `account`) | What it does                                  |
| --------------------------------- | ------------------------------- | --------------------------------------------- |
| `GET /`                           | none                            | The home page                                 |
| `GET /assets/stats.js`            | none                            | The statistics script                         |
| `POST /session`                   | none                            | Stub sign-in: `user`, `organisation?`         |
| `POST /session/end`               | none                            | Sign-out                                      |
| `GET /api/me`                     | none                            | Who is signed in; which features may run      |
| `GET /api/preferences`            | `preferences`                   | The theme the browser keeps                   |
| `POST /api/views`                 | `analytics`                     | Counts a page view                            |
| `GET /api/recommendations`        | `analytics`, `recommendations`  | Suggestions from the page the visitor opened  |
| `POST /api/loyalty`               | `loyalty`                       | Joins the loyalty programme                   |
| `GET`, `POST /api/team/wishlist`  | `team`                          | The organisation's wish list                  |
| `GET /api/users/:id/features`     | none                            | The consent state of a customer, by opaque ID |
| `GET /account`                    | `orders`                        | The account page: the customer's orders       |
| `GET`, `POST /account/api/orders` | `orders`                        | The customer's orders; places one             |
| `POST /account/api/updates`       | `order-updates`                 | Tells the mailer and the parcel service       |

Every route lists `account`, a required declaration: the session is read on every request, and
the shop keeps it under `account` (the `identity` option in [`src/index.ts`](src/index.ts)). A
request that shows or uses the customer number states `account` in `Consentedge-Processed`.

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
  `consentedge` CLI. The app runs from a working copy in a temporary directory, so a test can
  change `PRIVACY.md` and run the CLI as a developer would.

What the environment plays or shortens (`e2e/server.ts`):

| What                      | In the tests                                                                                                           |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| The admin sign-in         | A small server issues the tokens Cloudflare Access would (`e2e/support/idp.ts`)                                        |
| The line to core          | A forwarding server on core's port (`e2e/support/switch.ts`). A test can close it, or let reads through and no records |
| Cron triggers             | `wrangler dev` fires none. The server calls the scheduled run of each Worker every five seconds                        |
| The middleware's retries  | A record goes to the dead-letter queue after one retry, not twenty. From there on it is held and retried as deployed   |
| The shortest validity     | Core runs with `MIN_VALIDITY_SECONDS=1`, so a test can set a validity of 90 seconds and see it pass                    |
| The recipients of the app | The mailer and the parcel service do not exist; the app answers its own outbound requests                              |

| File                 | What it covers                                                                                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `01-policy`          | `PRIVACY.md` observed, kept as a pending version, approved in the admin dashboard                                                                                       |
| `02-consent`         | The consent page: unselected boxes, the three buttons, proof and receipt stored in core                                                                                 |
| `03-enforcement`     | API requests with and without consent; the processed header; undeclared cookie and script                                                                               |
| `04-withdrawal`      | A withdrawal expires cookies and storage at once; no second question for a version                                                                                      |
| `05-identity`        | Merge at sign-in, a decline that stays declined, the conflict prompt, the consent query, an organisation's declaration                                                  |
| `06-policy-change`   | A changed `PRIVACY.md`: the CLI, a pending version beside the one in force, asking again                                                                                |
| `07-proof-and-drift` | The proof in the admin dashboard; a build deployed without the CLI reported as drift                                                                                    |
| `08-deletion`        | A withdrawal and an erasure request on the site delete the labelled rows in the app                                                                                     |
| `09-zones`           | Entering the account area asks for its declarations only; the required one has no box and is shown once; an API request in the zone without the answer is rejected      |
| `10-holdings`        | Holdings; a deletion task the privacy contact marks done in the admin dashboard, and only then the erasure completes; the guidance on the policy page and in the portal |
| `11-waiting`         | A consent given while core is away is held, stays in effect and is delivered afterwards; the admin dashboard shows how many records wait and since when                 |
| `12-periods`         | Asking again from the validity minus the lead while the consent still counts; the end at the validity; the lifetime of the visitor cookie                               |

The suite uses the ports 8795 to 8799 (`E2E_CORE_PORT`, `E2E_IDP_PORT`, `E2E_SITE_PORT`,
`E2E_APP_PORT`, `E2E_CORE_INNER_PORT` move them) and takes about ten minutes. The visitor's place is fixed to Germany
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
| `src/pages.ts`, `src/assets.ts` | The home page, the account page, scripts  |
| `migrations/`                   | The shop's own tables                     |
