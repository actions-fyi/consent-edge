# @consentedge/analyzer

The static analysis of a TypeScript app that uses `@consentedge/sdk`. It builds the **one data
structure of all data paths**, the `DataGraph` of [PROTOCOL.md](../../PROTOCOL.md) §13: inputs,
transforming and merging steps, outputs, their labels, and the entries.

It only builds the graph. Everything that judges a graph is in `@consentedge/schema`:

- validity is `validateGraph`;
- change detection is `diffGraph` (the generic structural difference of two graphs) set against
  `compareDeclarations`, through `detectDrift`.

There is no detector for a particular kind of change, here or in the CLI. The fixtures under
`fixtures/differences` exist to show that the one mechanism reports every kind.

```ts
import { analyze } from "@consentedge/analyzer";

const { graph, locations, problems } = analyze({
  root: "/path/to/app", // holds tsconfig.json
  app: policy.app, // from the app's PRIVACY.md
  declarations: policy.declarations, // for what depends on what
});
```

`analyze` reads files and writes nothing. It uses the compiler API of the `typescript` package to
load the project of `tsconfig.json`. It throws a `ProjectError` when the project cannot be loaded.

| Result         | Meaning                                                                               |
| -------------- | ------------------------------------------------------------------------------------- |
| `graph`        | The `DataGraph`, in canonical order                                                   |
| `locations`    | File, line and column of every node, and a note why a node has no label. For messages |
| `problems`     | What the analysis cannot work with: a route it cannot read, no entry at all           |
| `buildModules` | The `consentedge.build.ts` files of the project. They are never analyzed              |

## How it works

`src/interpreter.ts` is an abstract interpreter. Every expression has a value that says which
graph nodes' data it may carry, and whether it is a store, a router, a function, the raw request
or `env`.

1. The top level of every module is read: store definitions, routers, routes, `withConsentedge`.
2. Every handler is followed: each route's handlers, the `fetch`, `queue` and `scheduled`
   handlers given to `withConsentedge`.
3. A call of a function of the project is followed with the values of its arguments, across
   modules, each call by itself, so two callers of one helper do not mix their data. Members of
   object literals, destructuring, closures, callbacks handed to library functions (`map`,
   `then`) and functions handed over as arguments are followed.
4. A call into a library or a global is not followed: its result carries what went in.
5. A call that **cannot** be followed becomes a node without a label, with edges from what was
   passed. `validateGraph` then reports `unlabelled` and `label_dropped`. Nothing is guessed: the
   function that might have been called is not visited. These are: a call through a computed
   member (`handlers[kind](x)`), a call of a parameter or variable that holds no known function,
   and a call of a member that is declared in the project without a body (an interface member).

Only code an entry reaches is part of the graph.

### What makes a node

The SDK's API is read by name, as named imports of `@consentedge/sdk` (also through a module of
the project that re-exports them). `src/sdk-api.ts` is the table; `test/units.test.ts` fails when
a name in it is not an export of the SDK. The section "What the analyzer relies on" of the SDK's
README is the other side of this contract.

| Code                                                             | Node                                                                          |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `readBody`, `readQuery`, `readHeader`, `readCookie`, `readParam` | Input, labelled with the declaration                                          |
| `<table>.select`, `.first`                                       | Input `store`, labelled with the declarations of the columns named            |
| `<kv>.get`, `<r2>.get`, `<queue>.receive`                        | Input `store`, labelled with the store's declaration and all it depends on    |
| `declaration("<id>")(fn)`, `@declaration("<id>")`                | Step, labelled with the declaration. Every argument leads into it             |
| `combine`, `field`                                               | Step without a label of its own: a merge, a transformation                    |
| `open`, `label`                                                  | No node: an edge into the step they are called in                             |
| `respond`                                                        | Output `response`, when labelled data goes in                                 |
| `<table>.insert`, `.update`                                      | One output `store` per column written, labelled with the column's declaration |
| `<kv>.put`, `<r2>.put`, `<queue>.send`                           | Output `store`, labelled with the store's declaration                         |
| `outbound` in declaration code                                   | Output `host` from the step, and an input `external` into it                  |

A node carries its own labels and those of every node that leads into it.

A declaration ID, a store definition or a column that is **not a literal** leaves the node without
a label, so it is reported.

### Reads around the SDK

These make an input with `sdk: false`, which `validateGraph` reports as `input_around_sdk`:

| Code                                                                                         | Source             |
| -------------------------------------------------------------------------------------------- | ------------------ |
| `request.json()`, `.text()`, `.formData()`, `.arrayBuffer()`, `.blob()`, `.bytes()`, `.body` | `body`             |
| `request.headers`                                                                            | `headers`          |
| `new URL(request.url).searchParams`, `.search`, `.href`                                      | `query`            |
| A router's `c.req.json()` …, `c.req.query()`, `c.req.header()`, `c.req.param()`              | as named           |
| `env.<BINDING>`, also as `c.env.<BINDING>`                                                   | `store`            |
| The global `fetch`, also as `globalThis.fetch`                                               | `external`         |
| `message.body` of a queue batch                                                              | `store`            |
| The request, a router's context or `env` handed whole to a library function                  | `headers`, `store` |

Not inputs: `request.method`, the path of the URL, `request.cf`, and `c.req.param(...)` as the
third argument of `readParam`. The setup function and the `session` callback of
`withConsentedge` are not followed. The request is known by where it comes from (the parameters
of the handlers), not by its type, so the analysis does not need the Worker's types.

Labelled data handed to `console.*` makes a node without a label: the label is dropped there.
Labelled data handed to the global `fetch` also makes an output `host`.

### Entries

- **Routers.** `new Hono()` from `hono`: `get`, `post`, `put`, `patch`, `delete`, `options`,
  `head`, `all`, `on`, `use`, `route`, `basePath`, also chained. Paths and prefixes must be
  string literals. `:id{[0-9]+}` loses its expression; a final optional `:id?` gives two entries.
  A middleware's inputs count for every route its path covers, whatever the order of
  registration.
- **No router.** An app whose `fetch` handler does everything gets one entry, `ALL /*`.
- What the `fetch` handler given to `withConsentedge` reads before it hands over to the router
  counts for every entry.
- An entry is a `page` when its handlers answer with HTML: a router's `c.html(...)`, or a string
  literal that starts with `text/html`. Otherwise it is `api`.
- **Queue and scheduled handlers** are followed like requests. Each is an entry of kind `queue`
  or `scheduled`, named by `at`: the place where the handlers are given to `withConsentedge`.
  They are in the graph and the lock file, and not in the route map.
- **What an entry runs.** Besides its `inputs`, an entry names in `runs` the steps and outputs
  its code makes that none of its inputs leads to: a function tied to a declaration that takes
  no input, or a write of a plain value to a labelled store. So the route map lists the
  declaration for the route, and the middleware does not report `processed_unmapped` for it.
- A route that reads nothing and runs nothing is an entry with empty `inputs` and `runs`. It is
  no data path (protocol §13) and never drift.

### Node IDs

`<file>#<symbol>:<key>`, e.g. `src/routes.ts#app.post(/signup):body:account`.

- The symbol is the chain of the functions around the code. A function is named by itself, by
  the variable or member it is the value of, or by the call it is passed to with that call's
  first string literal (`app.post(/signup)`).
- There are no line numbers: moving code inside a file is no difference. Renaming a function or
  moving it to another file is one.
- Two sites with the same place and key are numbered in source order: `…:field:id`,
  `…:field:id#2`.

## Limits

- TypeScript only. Routers other than Hono are not read: such an app gets the one entry `ALL /*`
  if it uses `withConsentedge`, and the request handed to the other router is a read around the
  SDK.
- Values are followed through variables, parameters, results, object literals and destructuring.
  They are not followed through fields of class instances (`this.x = value`), through
  constructors, getters and setters, or through members assigned after an object was made.
- Flow inside a function is not ordered: a variable is the union of everything assigned to it.
- `where` conditions of a table read are not edges into the read.
- `declaration("<id>")` kept in a variable and applied later is not recognised; the call is
  reported as one that cannot be followed.
- The analyzer does not check that data only flows into declarations that depend on its labels.
  The SDK's types and its run time do.
- `app.onError` handlers are not followed.

## Commands and tests

```sh
pnpm --filter @consentedge/analyzer typecheck
pnpm --filter @consentedge/analyzer test
```

Vitest in Node. The fixture projects are in `fixtures/`; they import `@consentedge/sdk` and
`hono` without having them installed, which the analysis does not need.

| Fixture               | Shows                                                                                                                                                                                                                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clean/`              | A complete app: router, stores, both forms of declaration code, queue, scheduled. Its `consentedge.lock.json`, `routes.json` and `consentedge.build.ts` are written by the CLI                                                                                                                             |
| `differences/<kind>/` | Overlays of `clean/`: files that replace its files. One for each kind of structural difference: node, edge and entry, added, removed and changed. `static-route` adds a route that reads nothing, which is no data path; `entry-runs` adds a route whose handler runs declaration code no input leads into |
| `invalid/<rule>/`     | Overlays that break one rule each: reads around the SDK, an unknown label, an ID that is no literal, a call that cannot be followed, a label dropped at the console                                                                                                                                        |
| `forms/`              | The wrapper around an arrow function, a function expression and a declared function; the decorator; steps that call steps; an app without a router                                                                                                                                                         |
| `cross-module/`       | A value followed through four modules; the SDK re-exported by a module of the app; a mounted router; a middleware                                                                                                                                                                                          |

`test/inline.test.ts` writes small projects in the test, one for each thing the analysis follows
or finds. The CLI's tests run the commands on the same fixtures.

After changing `fixtures/clean`, run `node ../../../cli/bin/consentedge.js update` in it.
