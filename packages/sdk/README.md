# @consentedge/sdk

The integration kit's runtime for TypeScript apps on Cloudflare Workers.

- **Inputs enter through the SDK and are labelled there**, each with the declaration its data is
  collected under. The label travels in the type and at run time.
- **Code is tied to a declaration in code**: `declaration("newsletter")`, as a decorator on class
  members or as a wrapper of plain functions. When such code is about to run, the SDK checks the
  current party's consent. Without it the code does not run and the result is a typed refusal.
- **Labelled data leaves through the SDK only where its declarations allow**: store writes,
  responses, outbound requests, queue sends.
- **The party is set once per request**, from the middleware's signed consent header and the
  app's own session.
- **The app keeps a copy of its parties' consent records** in its own D1 database and exchanges
  it with core in the background. No request path of the app depends on core being reachable.
  Only `core-client.ts` sends requests to core.
- **The SDK notes where labelled data went**: a holding for every store write and every
  outbound request, by owner party, never the value. Deletion, deletion tasks for the privacy
  contact and the answer to "what do you hold of me" come from the holdings.

The SDK does not check routes. Serving or refusing a request is the middleware's job
([PROTOCOL.md](../../PROTOCOL.md) §12). Every protocol type, header name, route and decision
comes from `@consentedge/schema`.

## Setup

```jsonc
// wrangler.jsonc
{ "compatibility_flags": ["nodejs_compat"] } // or "nodejs_als"
```

```ts
import { withConsentedge } from "@consentedge/sdk";
import { build } from "./consentedge.build.ts";
import { jobs, users } from "./stores.ts";

export default withConsentedge<Env>(
  (env) => ({
    build,
    db: env.DB,
    coreUrl: env.CORE_URL,
    signingKey: env.SIGNING_KEY, // a Worker secret: the app's Ed25519 private JWK
    siteOrigin: env.SITE_ORIGIN, // the site the middleware stands on
    identity: "account", // the declaration the session and the party's IDs are kept under
    session: (request) => readSession(request), // { user, organisation?, authority? } or null
    stores: [users, jobs],
  }),
  {
    fetch: (request, env, ctx) => app.fetch(request, env, ctx),
    queue: (batch) => consume(batch),
    scheduled: () => undefined, // the SDK's maintenance runs on every scheduled event
  },
);
```

`withConsentedge` is the one entry. For every request it

1. answers the SDK's own paths (see "Paths the SDK serves");
2. sets the party once and carries it through the request;
3. runs the app's handler;
4. sets `Consentedge-Processed` to the declarations the request actually processed, and
   `Consentedge-Identity` when the app's session is news to the middleware.

The instance is made once per `env` object, which is once per isolate. It does no I/O until it
is used: the SDK's tables are created at first use.

### Why an AsyncLocalStorage and not a parameter

The party travels in an `AsyncLocalStorage` (`node:async_hooks`). Two reasons:

- A decorator on a class member cannot add a parameter to the member. With an explicit context
  the decorator form and the wrapper form would need different signatures.
- "Identity is set once per request, not passed to every call." A context parameter would be
  passed to every call.

The cost is the compatibility flag. Every exported function that needs the party throws a
`ScopeError` outside the wrapped handlers.

## The build module

`consentedge update` emits one module beside the app's `PRIVACY.md`. Its file name is
`consentedge.build.ts` (`BUILD_FILE_NAME`). Its shape is the type `Build`:

```ts
// Generated. Do not edit.
export const build = {
  v: 0,
  app: "example",
  // The snapshot of every declaration of PRIVACY.md (`snapshotDeclarations`), sorted by ID:
  // id, revision, optional, owner, category, jurisdiction, dependsOn, data, recipients, hosts,
  // scripts, retention (if any), cookies, storage, zones, deletion, block.
  declarations: [
    { id: "account", revision: 1, optional: false, owner: "person", dependsOn: [] /* … */ },
    {
      id: "newsletter",
      revision: 1,
      optional: true,
      owner: "person",
      dependsOn: ["account"] /* … */,
    },
  ],
  // PRIVACY.md as it is in the repository. Served unchanged: variables are not filled.
  privacy: "<!-- consentedge:policy\napp: example\n…",
  // The route map (`routeMap(graph)`, protocol §13). Served unchanged.
  routes: { v: 0, app: "example", graph: "sha256:…", routes: [/* … */] },
} as const;

declare module "@consentedge/sdk" {
  interface Register {
    build: typeof build;
  }
}
```

- `as const` is what makes the IDs and `dependsOn` lists types.
- The `declare module` block registers the build's type. From then on `DeclarationId` is
  `DeclarationIdOf<typeof build>` in every file of the program, and `Reach<Id>` follows
  `dependsOn`. Without a registered build both are `string`.
- At start the SDK checks the module: `declarations` against `DeclarationSnapshotSchema`,
  `routes` against `RouteMapSchema`, the app slug. A module that does not fit throws a
  `ConfigurationError`.
- `scripts/build-fixture.ts` writes such a module for the tests
  (`test/support/consentedge.build.ts`, from `test/support/PRIVACY.md`). It is what the CLI's
  emitter has to produce.

Features are the app's own: each names the declarations it needs. They are an option and a
second, optional entry of `Register`:

```ts
export const features = { digest: ["newsletter"] } as const satisfies Features;
declare module "@consentedge/sdk" {
  interface Register {
    features: typeof features;
  }
}
```

### A wrong declaration ID does not compile

```ts
declaration("newsletters");
```

`tsgo` answers:

```
error TS2345: Argument of type '"newsletters"' is not assignable to parameter of type '"account" | "catalogue" | "members-area" | "members-chat" | "newsletter" | "performance-tracking" | "reading-habits" | "team-directory"'.
```

Data wired into code whose declaration does not depend on its label:

```ts
track(draft); // track is declaration("performance-tracking"); draft is Labelled<string, "account" | "newsletter">
```

```
error TS2345: Argument of type 'Labelled<string, "account" | "newsletter">' is not assignable to parameter of type 'Usable<string, "performance-tracking">'.
  Type 'Labelled<string, "account" | "newsletter">' is not assignable to type 'Labelled<string, "account" | "performance-tracking">'.
    Type '"account" | "newsletter"' is not assignable to type '"account" | "performance-tracking"'.
      Type '"newsletter"' is not assignable to type '"account" | "performance-tracking"'.
```

A decorated member whose result drops a label (`StepResult<number, "newsletter">` for an input
labelled `"account"`):

```
error TS1241: Unable to resolve signature of method decorator when called as an expression.
  No overload matches this call.
    The last overload gave the following error.
      Argument of type '(input: Labelled<string, "account">) => StepResult<number, "newsletter">' is not assignable to parameter of type '((this: M, input: Labelled<string, "account">) => StepResult<number, "newsletter">) & { "the result must also be labelled with": "account"; }'.
```

`test/types.test.ts` holds these and more as `// @ts-expect-error` lines. The type check is the
test.

## Labels

`Labelled<T, D>` is a value of type `T` labelled with the declarations `D` (a union of IDs).

- The raw value is in a JavaScript private field. It cannot be read, logged, spread, cloned or
  serialised from outside the SDK. `JSON.stringify` and string conversion give
  `[labelled account,newsletter]`.
- `labels` is the sorted list of declarations, as plain data.
- A value may stand in where more labels are expected, never where fewer are. A label cannot be
  dropped by assignment.
- `combine({ a, b })` and `combine([a, b])` join values into one. The labels join: the result
  carries every label of every part.
- `field(row, "email")` takes one member. It keeps the labels of the whole.

**The one rule.** A value may be used by a declaration when every one of its labels is that
declaration or one it depends on, directly or through others. This set is the declaration's
_reach_ (`Reach<Id>`). The rule decides what code of a declaration can open, and what a store of
a declaration accepts. Dependencies are how paths merge into combined labels: `newsletter` uses
the email address of `account`, so it says `depends-on: account`.

The types are an early warning. The enforcement is at run time: every check above is made again
when the code runs, and a violation throws a `LabelError` that names declarations, never values.

## Declaration code

`declaration(id)` is one function with two uses.

As a **wrapper of a plain function**. The function is written with plain parameters. Callers pass
labelled values; the SDK opens them.

```ts
export const compose = declaration("newsletter")(
  (user: { email: string | null }, edition: Edition): Draft => ({
    to: user.email ?? "",
    subject: edition.title,
  }),
);

const draft = await compose(user, edition);
// Labelled<Draft, "newsletter" | "account" | "catalogue"> | Refused
```

As a **standard decorator on a class method**. A decorator cannot change the type of a member,
so the member is written with the outer signature: labelled parameters, and a `StepResult`. It
opens inputs with `open` and labels its result with `label`.

```ts
class Mailer {
  @declaration("newsletter")
  async deliver(
    draft: Labelled<Draft, "newsletter" | "account">,
  ): StepResult<number, "newsletter" | "account"> {
    const response = await outbound("https://mailer.example/send", {
      method: "POST",
      body: JSON.stringify(open(draft)),
    });
    return label(response.status);
  }
}
```

In both forms, when the code is about to run:

1. A `Refused` among the arguments is the result. A step that did not run cannot feed the next.
2. Every label of every argument must be within the reach of the declaration (`LabelError`
   otherwise).
3. The SDK decides whether the current party is entitled to the declaration, with its
   dependencies, its jurisdiction, its zones and Global Privacy Control (protocol §8; see
   "Decisions").
4. Not entitled: the code does not run. The result is a `Refused` with `declaration`, `reason`
   and, for `dependency_not_entitled`, `dependency`. On a path outside the zones of the
   declaration the reason is `outside_zone`. For a required declaration with zones that the
   party was not shown yet it is `not_presented`.
5. Entitled: the code runs. Its result is labelled with the declaration and with every label
   that went in or was opened. The declaration and those labels count as processed.

`Refused` is a value, not an exception. A result that may be a refusal has to be narrowed
(`isRefused`) before an output accepts it. `respondRefused(refused)` turns it into the problem
the middleware would answer with.

The decorator needs bundling that lowers standard decorators. Wrangler's bundler (esbuild) does.
Vitest's default transform does not; `vitest.config.ts` here shows the small plugin that lets
esbuild do it.

## Inputs

| Call                                   | Gives                                                             |
| -------------------------------------- | ----------------------------------------------------------------- |
| `readBody(declaration, schema)`        | The body (JSON, or the string fields of a form), validated        |
| `readQuery(declaration, name)`         | One query parameter, or `null`                                    |
| `readHeader(declaration, name)`        | One request header, or `null`                                     |
| `readCookie(declaration, name)`        | One cookie of the request, or `null`                              |
| `readParam(declaration, name, value)`  | A path parameter the app's router took from the URL               |
| `table.select`, `table.first`          | Rows of a D1 table, labelled with the declarations of the columns |
| `kvStore.get`, `r2Store.get`           | A value as it was written, with the labels it was written with    |
| `queueStore.receive(message, handler)` | A message as it was sent, handled for the party it was sent for   |
| `outbound(url, init)`                  | The response of an outbound request, inside declaration code      |

- `readBody` reads the body once per request. Several calls with different schemas each take
  their part: `readBody("account", AccountSchema)`, `readBody("newsletter", OptInSchema)`.
- A body that does not fit throws an `InputError`. If the handler lets it pass, the response is a
  400 problem with the paths and expectations, never the value received.
  A router that catches errors itself has to pass this one on. Hono answers 500 for anything a
  handler throws unless the app says `app.onError((error) => { throw error; })`.
- Reading and labelling is not processing. Consent is checked where data is used: in declaration
  code, at a write, at a response.

## Stores

A store says which declaration its data belongs to. Declare stores at module level and list all
of them in the `stores` option. A store that is not listed cannot be used (`LabelError`):
deletion and retention go by that list.

```ts
export const users = table("DB", "users", {
  subject: { column: "id", kind: "person" },
  age: {
    account: { column: "created_at", unit: "ms" },
    newsletter: { column: "digest_since", unit: "ms" },
  },
  columns: {
    id: text("account", "not null"),
    email: text("account"),
    created_at: integer("account", "not null"),
    digest_day: text("newsletter"),
    digest_since: integer("newsletter"),
  },
});
export const previews = kv("CACHE", {
  declaration: "newsletter",
  prefix: "preview:",
  subject: "person",
});
export const avatars = r2("FILES", {
  declaration: "account",
  prefix: "avatar/",
  subject: "person",
});
export const jobs = queue("JOBS", { declaration: "newsletter", schema: DraftSchema });
```

The first argument is the name of the binding in the Worker's `env`.

**D1 tables.** `text`, `integer` and `real` name the declaration of a column; nullable unless
`"not null"`.

- `select(columns, where?, options?)` and `first(…)` label each row with the declarations of the
  columns read. `where` is equality on columns; `options` are `limit`, `orderBy`, `descending`.
- `insert(values, { replace? })`, `update(where, values)`, `delete(where)`.
- `subject` names the column with the subject's opaque ID and the kind of subject.
- `age` says, per declaration, which column tells how old that declaration's data in a row is.
  Every declaration with a `retention` needs one (`ConfigurationError` otherwise).
- A column that is `"not null"` must belong to the declaration of the subject column: other
  declarations' data is erased by setting it to `NULL`.
- Table and column names go into SQL as they are; their form is checked.

**KV and R2.** One declaration per store. Keys of a store about subjects are the subject's opaque
ID, or the ID followed by `:` and more (`u1`, `u1:latest`). `subject: null` is for data about
nobody.

- KV values rest in an envelope `{ consentedge: 0, labels, body }`. A read gives back the labels
  that were written. If the declaration has a retention, the value is written with that expiry.
- R2 objects keep their labels in the custom metadata `consentedge-labels`.
- A value that was not written through the SDK is not read (`LabelError`).

**Queues.** `send` wraps the message in the envelope and adds the current party, its place,
whether the GPC signal was set, and the reference of the party's holding at the queue (`ref`
in the options, or one the SDK makes up). `receive(message, handler)` runs the handler for that party.
There is no request and no consent header in a consumer, so decisions come from the app's own
records, as they are when the message is handled. A party that withdrew in between is refused.

**Writes.** Every write goes through the same steps:

1. A `Refused` among the values is the answer.
2. A labelled value fits a place when its labels are within the reach of the place's declaration.
3. The current party must be entitled to every declaration written to. If not, nothing is written
   and the answer is a `Refused`.
4. The declarations written to count as processed.
5. A holding is kept for each declaration written to (see "Holdings"), before the data is
   written.

## Outputs

| Call                             | Allowed when                                                                |
| -------------------------------- | --------------------------------------------------------------------------- |
| `respond(value, init?)`          | The current party is entitled to every label of the value                   |
| `respondRefused(refused, init?)` | Always: it is the refusal as a problem                                      |
| `table.insert`, `table.update`   | See "Writes"                                                                |
| `kvStore.put`, `r2Store.put`     | See "Writes"                                                                |
| `queueStore.send`                | See "Writes"                                                                |
| `outbound(url, init, { ref? })`  | Inside declaration code, to a host that matches the declaration's `hosts`   |
| `log(event, fields)`             | Always, but a labelled value is written as its labels, never as its content |

- `respond` sends a string as text and anything else as JSON. Plain data is sent as it is. A
  labelled value inside plain data is a type error; use `combine`. If the party is not entitled
  to a label, the response is `respondRefused` for it.
- `respondRefused` answers `consent_required` (403) with the declaration and the path of the
  consent page, `declaration_not_offered` (503), or `not_found` (404) for `not_in_jurisdiction`
  and `outside_zone`. The problem carries `reason`.
- `outbound` returns the response as it is. It is inside declaration code, and what that code
  returns is labelled with the declaration. The party of the request then has a holding at the
  host. `ref` is the app's reference for what the recipient now holds, such as the ID the
  recipient knows the record by: an identifier, never the value. A deletion task names it.
- No declaration allows labelled data in a log.

## The party of a request

The party is one person, one organisation or one anonymous visitor (protocol §2). It is set
once, before the handler runs:

| The app's session says | The consent header names | Party               | `Consentedge-Identity` |
| ---------------------- | ------------------------ | ------------------- | ---------------------- |
| a person               | the same party           | that party          | not set                |
| a person               | another party, or nobody | the session's party | the identity assertion |
| nobody                 | an anonymous visitor     | the visitor         | not set                |
| nobody                 | a person or organisation | nobody              | `none`                 |
| nobody                 | nobody                   | nobody              | not set                |

- A session with `organisation` makes the organisation the party. The person is the actor. Its
  authority defaults to none: a member is checked against the organisation's consent and can
  change nothing. An authorised representative has `authority: ["consent.manage"]`.
- A session without `organisation` makes the person the party, with both scopes.
- `identify(session | null)` tells the SDK that the session changed in this request (sign-in,
  sign-out, switching organisation). The rest of the request runs for the new party, and the
  response carries the assertion or `none`.
- The consent header (`Consentedge-Consent`) is verified against the middleware's keys: issuer
  (`siteOrigin`), audience (the app), type, lifetime. The keys come from the `gateKeys` option, or
  are read from `/.well-known/consentedge/gate-jwks.json` with `gateFetch`, cached in the
  instance and in D1, and read again at most once a minute when a token does not verify.
- A header that does not verify counts for nothing. The failure is reported through `onError`
  (`area: "consent_header"`).
- User IDs are opaque IDs (protocol §2). An email address throws a `ConfigurationError`.

`currentParty()` gives the party. With the option `identity: "<declaration>"` the app names the
declaration it keeps a party's identity under (the session, the opaque IDs), usually a required
one such as `account`. A request that asks for the party then states that declaration in
`Consentedge-Processed`, and the analyzer labels what the `session` and `organisationOf`
callbacks read with it. The IDs themselves stay plain strings: the types do not carry that
label. `asParty(sessionOrSubject, fn, { region? })` runs `fn` for
another party, for background work. What it processes counts for the request around it.

### Decisions

`decide` in `src/decide.ts` makes the decision of protocol §8, once per declaration and scope.

- **For the party the consent header names**, the middleware's decision counts: the declaration
  is entitled exactly when the header's `ent` lists it. One exception: a withdrawal recorded in
  the app that is later than the consent the header names refuses it (`consent_withdrawn`), and
  refuses every declaration that depends on the withdrawn one (`dependency_not_entitled`), so a
  withdrawal takes effect at once, also while the middleware's state is older. When `ent` does
  not list a declaration, the reason is worked out from the state the header carries.
- **For any other party, and without a consent header**, the decision is made from the app's own
  records and the policy version in force as last read from core: `entitled()` with the grants
  and the `presented` list of `computeConsentState`, the site's two periods, the jurisdiction,
  the path of the request and `gpcRefused`.
- **Zones.** The path is the request's, as zones see it (`zonePath`). A declaration with zones
  is entitled only on a path inside them. The middleware decided for the same path, so `ent`
  lists a zoned declaration only inside its zones. Outside a request (a queue consumer, a
  scheduled run, `asParty`, the consent query for a user ID) there is no path: the decision is
  about the site as a whole, and zones do not limit it.
- **A required declaration with zones** needs no consent, but it must have been presented to
  the party for the policy version in force (`not_presented` otherwise).
- **The two periods** (protocol §7) are the site's settings at core: the validity, after which a
  consent reads `expired`, and the ask-again lead. The SDK reads them with every sync. Until
  then the `consentValidity` option or the default (`P1Y`) stands in. A consent inside the
  ask-again lead still counts: asking again is the middleware's job. The answer is a new
  consent record of the same party and arrives through sync.
- **The jurisdiction** is the header's. Without a header it is resolved from Cloudflare's
  location data of the request (`request.cf.country`, `regionCode`), like the middleware does. In
  a queue consumer it is the one the message carries. Elsewhere it is unknown, which gets the
  strictest rule and counts as the European Union.
- **Before the app has read a policy version from core**, nothing is in force locally: no
  declaration is entitled from local state, required ones included. The first decision asks core
  for it after the response. `assumeBuildInForce` lets the build stand in, for development.

## The consent query

To leave a feature out up front:

| Call                                  | Answers                                                                |
| ------------------------------------- | ---------------------------------------------------------------------- |
| `consentTo(declaration)`              | `{ declaration, entitled, reason, dependency? }` for the current party |
| `consentToFeature(feature)`           | `{ feature, entitled, declarations }`: every declaration is needed     |
| `userConsentTo(user, declaration)`    | The same for an opaque user ID, from the app's own records             |
| `userConsentToFeature(user, feature)` | The same for a feature                                                 |

`user` is the app's opaque ID, or `{ user, organisation?, region? }`.

- A declaration about a person's data is checked against the person.
- A declaration about an organisation's data is checked against the organisation the person is
  a member of: `organisation` in the query, else the `organisationOf` option. A person without an
  organisation gets `wrong_party_kind`. Members have no consent of their own.
- The place is `region` (`DE`, `US-CA`), else the place of the party's latest consent record,
  else unknown. Global Privacy Control is a signal of a request and is not applied here.

## Holdings

Whenever labelled data is stored or sent out, the SDK keeps a **holding** (protocol §7,
"Holdings and deletion"): `{ subject, declaration, target, ref, heldAt }`. It says whose data
went where and what finds it again. It never holds the value.

| Where the data goes            | Target                       | Owner (`subject`)                          | `ref`                                           |
| ------------------------------ | ---------------------------- | ------------------------------------------ | ----------------------------------------------- |
| `table.insert`, `table.update` | store `d1:<BINDING>.<name>`  | The subject the row's subject column names | That column's value: the row key                |
| `kvStore.put`, `r2Store.put`   | store `kv:…`, `r2:…`         | The subject whose ID the key starts with   | The key                                         |
| `queueStore.send`              | store `queue:<BINDING>`      | The party of the scope                     | `options.ref`, or one the SDK makes up          |
| `outbound(url, init, { ref })` | host, in normalised spelling | The party of the scope                     | `ref`, the app's reference; `-` when none given |

- One holding per declaration written to, per owner, target and reference. Keeping it again
  renews its time.
- Where the place names no owner (a store with `subject: null`, a table write that names no
  row by its subject column), the owner is the party of the scope, and for the table write the
  reference is `-`. Without a party nothing is kept: the data is about nobody.
- A holding is dropped when the data is gone: the app deletes it (`kvStore.delete`,
  `r2Store.delete`, `table.delete` by the subject column), the retention sweep removes it, a
  queue message was handled, the SDK deleted it after a withdrawal or an erasure, or the
  privacy contact marked the deletion task done.
- `holdingsOf(party?)` answers "what do you hold of this party" as a `HoldingsDocument`: for
  the party of the request, for a session (`{ user }`) or for a subject ID. An export contains
  the same document (`ExportBundle.holdings`).
- A store's name must be at most 256 printable ASCII characters without spaces
  (`ConfigurationError` otherwise): it names the store in holdings and in `deletion` rules.

**What happens to a holding when the data must go** is decided by `deletionFor` from the
declaration's `deletion` rules in `PRIVACY.md` (protocol §3):

| Decision    | When                                    | The SDK                                                                                           |
| ----------- | --------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `automatic` | A store no rule names                   | Deletes the data and drops the holding                                                            |
| `manual`    | A rule says so, or a host no rule names | Makes a deletion task for core, with the rule's text as instructions. The holding stays till done |
| `user`      | A rule says so                          | Sends nothing. `userGuidance(declarations \| "all")` gives the app the text and link to show      |

- A deletion task rests in the app's database (table `tasks`) and is sent to core after the
  response and by every scheduled run, until core takes it. No request waits for core.
- One open task per holding, cause and request: making it again changes nothing.
- When the privacy contact marks a task done, core sends `deletion_task.done`: the holding is
  dropped. The scheduled run also asks core for done tasks, so a lost webhook loses time only.
- The rules come from the policy version in force, else from the build.

## Withdrawal, deletion, retention

- `withdraw(declarations)` records a `withdrawn` event for the current party (protocol §7). It
  counts at once. After the response it is sent to core and the data is deleted. It throws a
  `RecordRefusedError` with a code: `no_party`, `missing_authority`, or a refusal of
  `recordRefusal` (`not_optional`, `wrong_party_kind`, `unknown_declaration`).
- The app cannot record consent. Consent is given on the middleware's page and arrives through
  sync.
- **Deletion is driven by the labels.** When a record that ends a consent is stored, in the app
  or from core, a deletion order is written for each declaration that then reads `withdrawn`,
  or reads `declined` after it was allowed once (a later decline). `processDeletions` carries
  the orders out:
  - a table whose subject column belongs to the declaration loses the subject's rows;
  - any other table has the declaration's columns set to `NULL` for the subject;
  - a KV or R2 store of the declaration loses the subject's keys.
  - The data of the withdrawn declaration goes, and the data of every declaration that depends
    on it (`dependentsOf`): such data may be derived from the withdrawn one, and the dependent
    declaration is no longer entitled. The same holds for an erasure of one declaration.
  - An order that a later consent superseded is dropped. A failed order stays and is retried.
  - Then the party's holdings of those declarations are gone through (see "Holdings"): what the
    SDK deleted is dropped, and what needs a manual step becomes a deletion task.
- **Retention.** `sweepRetention` goes through every declaration with a `retention`: rows whose
  `age` column for that declaration is older are deleted or have the columns set to `NULL`, by
  the same rule; R2 objects are deleted by their upload time; KV values expire by themselves.
- **Data-subject requests** (protocol §11). An erasure removes the subject's data from every
  store, or with `declaration` only the data labelled with it, and goes through the subject's
  holdings: each manual step becomes a deletion task of the request. The request is `completed`
  here when the automatic deletion ran and the tasks were sent. While core cannot be reached
  for the tasks it stays `in_progress`, and that is no failed attempt. The status report names
  the number of tasks (`tasks`); core completes the request when all of them are done. An
  export gathers what every store holds about the subject, the holdings and the consent
  records, and hands it to `deliverExport`. The status is reported to core. After
  `MAX_REQUEST_ATTEMPTS` failures a request is `failed`.
- `portalUrl()` gives the privacy portal's URL with a fresh identity token in the fragment.

`maintain()` runs sync, deletions, deletion tasks, requests and the retention sweep, and tells
core how many records still wait. `withConsentedge` does it on every scheduled event unless
`maintainOnSchedule` is `false`. Give the Worker a cron trigger: the scheduled run is what
offers everything again that core has not taken yet.

## Paths the SDK serves

| Path                                    | Content                                                                          |
| --------------------------------------- | -------------------------------------------------------------------------------- |
| `/.well-known/consentedge/PRIVACY.md`   | `build.privacy`, `text/markdown; charset=utf-8`                                  |
| `/.well-known/consentedge/routes.json`  | `build.routes`                                                                   |
| `/.well-known/consentedge/identity`     | `{ assertion }` for the request's session, or `{ assertion: null }`              |
| `/.well-known/jwks.json`                | The app's public keys, for the middleware and for core                           |
| `<basePath>/export`, `<basePath>/erase` | Start a data-subject request (signed by core)                                    |
| `<basePath>/requests/{id}`              | Its status (signed by core)                                                      |
| `<basePath>/webhooks`                   | `sync.poke`, `policy.in_force`, `request.created`, `deletion_task.done` (signed) |
| `<basePath>/.well-known/jwks.json`      | The app's public keys                                                            |

`basePath` defaults to `/consentedge`. It is the path part of the base URL the app registers at
core. Requests from core are verified against core's key set (cached in D1, read again at most
once a minute after a failure), bound to method, URL and body, and accepted once. A webhook ID
is handled once. Any other path is the app's.

## Local state

The SDK keeps these tables in the app's D1 database, under `tablePrefix` (`consentedge_`):

| Table                         | Holds                                                                       |
| ----------------------------- | --------------------------------------------------------------------------- |
| `events`                      | The app's copy of its parties' events (protocol §7)                         |
| `outbox`                      | Events still to be sent to core, and those core refused for good            |
| `holdings`                    | Where labelled data went: owner, declaration, target, reference             |
| `tasks`                       | Deletion tasks on their way to core, and those core holds                   |
| `digests`, `buckets`, `dirty` | The app's side of the digest tree (protocol §9)                             |
| `meta`                        | The policy version in force, the site's settings, key sets, the sync cursor |
| `deletions`                   | Deletions owed after withdrawals                                            |
| `requests`                    | Data-subject requests                                                       |
| `seen`                        | Signature IDs and webhook IDs already handled                               |
| `migrations`                  | The schema version                                                          |

Nothing derived is stored: grants are computed from the events when they are asked for. No table
has a column for an IP address, a user agent or free text. `src/db/migrations.ts` holds the
schema; append a migration to change it.

**Sync** (`src/sync.ts`) is the procedure of protocol §9: send the outbox, read the policy
version in force, the site's settings and core's keys, compare roots, then buckets, then
subjects, and exchange the missing events both ways. It never throws because of core. A run
exchanges at most `maxSubjectsPerSync` subjects and the next goes on where it stopped. An event
from core is accepted only with its own ID, subject and app.

**Nothing is lost when core cannot take a record** (protocol §11, "Waiting records"). The SDK
has no queue of its own and so no dead-letter queue: an event and a deletion task rest in the
app's D1 database until core has taken them, and the scheduled run offers them again, for as
long as it takes. An event core refuses for a reason that may pass is offered again with a
growing delay, at most six hours. Only a refusal core gives for good is final: the event then
leaves the synced set. A refused withdrawal keeps counting in the app. After each scheduled run
the SDK tells core how many records wait and since when (`POST /v1/apps/{app}/waiting`); a
count of nothing is reported once.

## What the analyzer relies on

The static analysis reads this API from source code. It is meant to find every call below by
name, as a **named import from `@consentedge/sdk`**, with the declaration ID as a **string
literal**. The SDK has no other way to tie code or data to a declaration: no dynamic dispatch on
IDs, no registration by string at run time. A call whose ID is not a literal should be reported.

**Declaration markers**

| Form                                         | The step is          |
| -------------------------------------------- | -------------------- |
| `declaration("<id>")(<function expression>)` | The wrapped function |
| `@declaration("<id>")` on a class method     | The method           |

A marker's labels are its ID. Its node carries that label and every label that leads into it.
A marker kept in a variable or a member first (`const mark = declaration("<id>")`, then
`mark(fn)` or `@mark`) is followed by the analyzer too; the ID is still a literal.

**Inputs** (graph `source` in brackets)

| Call                                                            | Label                                                                       |
| --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `readBody("<id>", schema)` [`body`]                             | `<id>`                                                                      |
| `readQuery("<id>", "<name>")` [`query`]                         | `<id>`                                                                      |
| `readHeader("<id>", "<name>")` [`headers`]                      | `<id>`                                                                      |
| `readCookie("<id>", "<name>")` [`cookies`]                      | `<id>`                                                                      |
| `readParam("<id>", "<name>", value)` [`params`]                 | `<id>`                                                                      |
| `<table>.select([...columns], …)`, `<table>.first(…)` [`store`] | The declarations of the columns named                                       |
| `<kv>.get(key)`, `<r2>.get(key)` [`store`]                      | The store's declaration and its reach                                       |
| `<queue>.receive(message, handler)` [`store`]                   | The queue's declaration and its reach; the value is the handler's parameter |
| `outbound(url, init)` inside a step [`external`]                | The step's declaration                                                      |

**Stores** are module-level constants made by a call with literal arguments:

| Definition                                                                        | Target name           |
| --------------------------------------------------------------------------------- | --------------------- |
| `table("<BINDING>", "<name>", { subject, age?, columns: { c: text("<id>") … } })` | `d1:<BINDING>.<name>` |
| `kv("<BINDING>", { declaration: "<id>", prefix: "<p>", subject })`                | `kv:<BINDING>/<p>`    |
| `r2("<BINDING>", { declaration: "<id>", prefix: "<p>", subject })`                | `r2:<BINDING>/<p>`    |
| `queue("<BINDING>", { declaration: "<id>" })`                                     | `queue:<BINDING>`     |

Column helpers are `text`, `integer` and `real`; their first argument is the column's
declaration. The target names are the stores' `id` at run time.

**Steps that keep labels** (no declaration of their own)

| Call                               | Edge                                         |
| ---------------------------------- | -------------------------------------------- |
| `combine({ … })`, `combine([ … ])` | From every part to the result: a merge       |
| `field(value, "<key>")`            | From the value to the result                 |
| `open(value)`                      | From the value into the step it is called in |
| `label(value)`                     | The step's result                            |

**Outputs** (graph `sink` in brackets)

| Call                                                                   | Target                                        |
| ---------------------------------------------------------------------- | --------------------------------------------- |
| `respond(value, init?)` [`response`]                                   |                                               |
| `<table>.insert(values, …)`, `<table>.update(where, values)` [`store`] | `d1:<BINDING>.<name>`, per column of `values` |
| `<kv>.put(key, value)`, `<r2>.put(key, value)` [`store`]               | The store's ID                                |
| `<queue>.send(value)` [`store`]                                        | `queue:<BINDING>`                             |
| `outbound(url, init, options?)` inside a step [`host`]                 | The host of a literal URL                     |

**Not data paths.** `consentTo`, `consentToFeature`, `userConsentTo`, `userConsentToFeature`,
`withdraw`, `identify`, `asParty`, `portalUrl`, `holdingsOf`, `userGuidance`, `maintain`,
`log`, `respondRefused`, `isRefused`, `isLabelled`, `withConsentedge`.

**Reading around the SDK** is what the analyzer has to find, because the SDK cannot: `request.json()`,
`request.headers`, `env.<BINDING>` and the global `fetch` in app code are inputs with
`sdk: false` (`input_around_sdk`). The `session` callback is the one place that reads the
request by itself: it reads the app's session cookie.

**Entries.** The SDK does not know the app's routes. The analyzer takes them from the app's
router.

## Options

| Option                                | Meaning                                                                 | Default            |
| ------------------------------------- | ----------------------------------------------------------------------- | ------------------ |
| `build`                               | The `build` export of `consentedge.build.ts`                            | required           |
| `db`                                  | The app's D1 database                                                   | required           |
| `coreUrl`                             | Core's base URL                                                         | required           |
| `signingKey`                          | The app's Ed25519 private JWK, or its JSON                              | required           |
| `siteOrigin`                          | The origin of the site the middleware stands on                         | required           |
| `session`                             | `(request) => { user, organisation?, authority? } \| null`              | required           |
| `organisationOf`                      | `(user) => organisation \| null`, for the consent query                 | none               |
| `features`                            | `{ name: [declaration IDs] }`                                           | none               |
| `stores`                              | Every store of labelled data                                            | none               |
| `basePath`                            | Path of the endpoints for core                                          | `/consentedge`     |
| `gateKeys`                            | The middleware's public keys, instead of reading them from the site     | read from the site |
| `gateFetch`, `fetch`, `outboundFetch` | `fetch` for the middleware's keys, for core, for `outbound`             | the global `fetch` |
| `consentValidity`                     | How long a consent lasts, until the site's settings were read from core | `P1Y`              |
| `assumeBuildInForce`                  | Let the build stand in until a policy version was read from core        | `false`            |
| `maintainOnSchedule`                  | Run `maintain()` on every scheduled event                               | `true`             |
| `maxSubjectsPerSync`                  | Most subjects exchanged in one sync run                                 | 100                |
| `cacheTtlMs`                          | How long an isolate reuses the policy version it read from D1           | 30 000             |
| `tablePrefix`                         | Prefix of the SDK's tables                                              | `consentedge_`     |
| `portalUrl`, `coreIssuer`             | The privacy portal; the issuer of core's signatures                     | from `coreUrl`     |
| `deliverExport`                       | Stores an export bundle and returns `{ url, expiresAt }`                | exports fail       |
| `now`                                 | Clock in epoch milliseconds                                             | `Date.now`         |
| `onError`                             | Told about failures of background work. The SDK itself logs nothing     | none               |

## Errors

| Error                                                            | When                                                                     |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `ConfigurationError`                                             | Options, the build or a store definition cannot be used                  |
| `ScopeError`                                                     | Called outside the handlers `withConsentedge` wraps                      |
| `LabelError`                                                     | Labelled data used where its labels do not allow: a fault of the program |
| `InputError`                                                     | A request input does not fit its schema                                  |
| `RecordRefusedError`                                             | A withdrawal that the record rules do not allow                          |
| `CoreUnreachableError`, `CoreResponseError`, `EventRefusedError` | Background work with core; reported through `onError`                    |

A `Refused` is not an error.

## Choices

Where the model and PROTOCOL.md leave something open, this is what the SDK does.

| Choice                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------- |
| The build module is `consentedge.build.ts`, exports `build` and registers its type by module augmentation                              |
| Labels join by union; a value is usable by a declaration when its labels are within the declaration's reach                            |
| A refusal is a value (`Refused`), and it passes through the steps and writes it is handed to                                           |
| For the party the consent header names, `ent` decides; a later withdrawal in the app's records overrides it                            |
| The middleware's state is not used for another party than the one it names                                                             |
| Without a consent header the jurisdiction comes from `request.cf`; in the background it is unknown unless given                        |
| Nothing is entitled from local state before a policy version was read from core                                                        |
| "Processed" is: declaration code that ran with the labels that went in, declarations written to, labels responded                      |
| A write checks the current party's consent, also when the row is about somebody else; use `asParty` for that                           |
| A feature is a name for a list of declarations, given in the options; it is entitled when all of them are                              |
| A query for a user ID picks the party by the declaration's owner; the organisation comes from `organisationOf`                         |
| A member's authority defaults to none; a person's own to both scopes                                                                   |
| Withdrawal deletes the declaration's data and the data of every declaration that depends on it                                         |
| A row goes when its subject column belongs to the declaration; otherwise the declaration's columns are set to `NULL`                   |
| The age of data is given per declaration and table; KV uses the retention as expiry; R2 goes by upload time                            |
| An erasure does not remove the app's copy of the consent records: core holds them, and sync would bring them back                      |
| A transient refusal by core is retried until core takes the record; the wait between two offers grows to six hours                     |
| The owner of a holding is the subject the row or key names; where the place names none, the party of the scope                         |
| A holding's reference is the row key or the object key; for a queue and a host, what the app gives, else `-` or an ID the SDK makes up |
| A queue message is held while it is in transit: the holding goes when `receive` has handled it                                         |
| A holding at a store the app no longer lists cannot be deleted by the SDK: it stays and is reported through `onError`                  |
| A decline orders a deletion only after the declaration was allowed once                                                                |
| An erasure makes its own task for a holding, also when a withdrawal left one open for it                                               |
| A task core refuses (`foreign_app`, `unknown_request`) is kept as refused, reported, and not counted for its request                   |
| Tasks that are done or refused are removed after 30 days                                                                               |
| The waiting report counts pending events and unsent deletion tasks; zero is reported once after something waited                       |
| `outside_zone` answers 404 like `not_in_jurisdiction`; `not_presented` answers `consent_required` 403                                  |
| Outside a request there is no path, so zones do not limit a decision there                                                             |
| `not_in_jurisdiction` answers 404; `declaration_not_offered` 503; every other refusal `consent_required` 403                           |
| The identity assertion names the site's origin as `aud` and is valid for five minutes                                                  |

## Limits

- **Audience of a response.** Labels name declarations, not subjects. `respond` checks that the
  current party is entitled to the labels. It cannot tell whose data the value is.
- **Opening is checked at run time and by the analyzer, not by the types.** `open(value)` accepts
  any labelled value in the types; the reach is checked when it runs. `label(value)` is typed
  `Labelled<T, never>` so that it fits the declared result, which the decorator checks.
- **A store without a schema takes anything in the types.** `kv` and `queue` without `schema` hold
  `unknown`, so a wrongly labelled value is caught at run time only.
- **Inside declaration code values are plain.** Nothing in the SDK stops such code from writing
  them to `console.log` or the global `fetch`. That is the analyzer's to find.
- **The same zone.** A Worker's `fetch` to its own zone may not pass through the middleware. Then
  the middleware's keys cannot be read from the site: pass `gateKeys`, or a service binding's
  `fetch` as `gateFetch`.
- **Cookies and local storage as outputs** have no API here. The app sets cookies on its
  responses itself; the middleware enforces the patterns.
- **An R2 export** lists keys, sizes and upload times, not contents.
- **Request events.** The app does not record `request_export` or `request_erasure` itself.
  Requests are filed in the privacy portal and arrive from core.
- **No reconciliation limit.** Local consent keeps counting however long ago the last sync was.
- **A holding the user clears stays.** For a `user` rule the SDK cannot know that the user
  deleted the data at the target. The holding stays, and an export keeps listing it.
- **Holdings say where data was sent, not that it is still there.** A recipient may have
  deleted it. A table row that expires by an age column older than its last write keeps its
  holding until the next write is that old.
- **A table write that names no row** (`update` with a condition that is not the subject
  column) is held for the party of the scope with the reference `-`.
- **A visitor a merge links stays a separate owner.** Holdings, deletion and exports go by the
  subject asked for. What the app holds under a visitor's ID is not found through the account
  the visitor was merged into.
- **Consent can only be given for a zone on the middleware's page.** The SDK reads what was
  presented from the records; it presents nothing itself.

## What the flow prototype showed

The SDK's labels grew out of a prototype (`packages/flow`, removed). What it measured still
holds for the design kept here:

- **Compile-time labels stay readable and cheap.** A wrong wiring is a short error that names
  the offending declaration (see above). The number of declarations had no measurable effect on
  the type check up to 100; the cost is per call, 0.03 to 0.06 ms in `tsgo`.
- **The run-time cost is small against a D1 query**: 2 to 3 µs per step in the prototype, against
  270 to 430 µs for a local D1 point read.
- **Keep the types slim.** Declarations only. Every further type parameter shows up in every
  error.
- **The run-time check stays.** The types are an early warning, not the enforcement.
- **Values need an envelope where they rest.** For KV the labels are in the value, not in the
  metadata.
- **Step-by-step adoption works**: converted and unconverted code share a Worker, a database and
  a queue. `readParam` is the explicit way to label a value at the edge.

What did not carry over: labels that name subjects and cohorts, lineage records, purposes that
intersect on a join (labels now join by union), and processors with declared inputs (now
`declaration(id)`).

## Commands and tests

```sh
pnpm --filter @consentedge/sdk typecheck   # wrangler types, then tsgo; includes test/types.test.ts
pnpm --filter @consentedge/sdk test        # vitest in workerd
pnpm --filter @consentedge/sdk fixture     # after changing test/support/PRIVACY.md
```

Tests run in workerd through `@cloudflare/vitest-plugin`, against real local D1, KV, R2 and a
real queue (`wrangler.jsonc` is the test harness only). Nothing is faked.

- `test/support/core-double.ts` plays core: a fetch handler that follows the protocol (routes,
  tokens, digests, record rules, site settings, deletion tasks, waiting reports) and keeps its
  events and tasks in memory. It is the remote party, not a binding.
- `test/support/harness.ts` builds one world per test: fresh keys, a fresh table prefix, a
  middleware that signs consent headers as the real one does, a clock, and `call(input, fn)`,
  which runs `fn` inside a request to the wrapped handlers.
- `test/support/app.ts` is a small app: stores, declaration code in both forms, features.
- `test/support/worker.ts` is the test Worker. Its queue consumer keeps what it receives, so a
  test can see what went through the real queue.
