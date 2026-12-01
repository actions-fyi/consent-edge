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

| Result         | Meaning                                                                                                                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `graph`        | The `DataGraph`, in canonical order                                                                                                                                                                            |
| `locations`    | File, line and column of every node, and a note why a node has no label. For messages                                                                                                                          |
| `problems`     | What the analysis cannot work with: a route it cannot read, no entry at all, code no entry reaches, data outside the reach of the declaration it flows into, an assignment into an object it cannot find again |
| `buildModules` | The `consentedge.build.ts` files of the project. They are never analyzed                                                                                                                                       |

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
4. What is written into an object after it was made is kept with the object, and found through
   every variable and parameter that holds it: a member (`holder.v = x`), a field
   (`this.v = x`), an element or an entry (`list.push(x)`, `map.set(k, x)`: any method of a
   library called on the object), `Object.assign(target, …)`. An object is named by the place
   that makes it: a literal, a `new` expression, a class for all its instances.
   - **Accessors.** Assigning to a member that has a setter runs the setter with the value, and
     reading one that has a getter runs the getter. They are found by the member's declaration
     and by the object the value is: a setter of the class behind an interface, of a class the
     object's class extends, of an object literal. `Object.assign` runs the setters of its
     target; a compound assignment (`+=`) runs both.
   - **Thrown values.** A thrown value goes to the `catch` around it, in the same function or in
     one that called it. The value a promise rejects with is a thrown value: it goes to the
     `catch` around the `await`, to the handler given to `.catch(fn)` and to the second handler
     of `.then(ok, fn)`. `Promise.reject(x)` throws `x`.
   - **A router's error handler.** What the handlers of a route throw and do not catch goes to
     the handler given to the router's `onError`, as its first argument. A mounted router
     without one has the one of the router around it. The handler is code of every route of
     its router: what it reads and answers counts for each of them.
   - **What a callee writes into an object it was handed.** Where the analysis did not see the
     object being made (a library made it), the data goes back to the variable the argument
     was.
5. A call into a library or a global is not followed: its result carries what went in.
6. A call that **cannot** be followed becomes a node without a label, with edges from what was
   passed. `validateGraph` then reports `unlabelled` and `label_dropped`. Nothing is guessed: the
   function that might have been called is not visited. These are: a call through a computed
   member (`handlers[kind](x)`), a call of a parameter or variable that holds no known function,
   and a call of a member that is declared in the project without a body (an interface member).
7. An **assignment that cannot be followed** becomes a node without a label too (`write:…`), and
   the problem `untracked_write`: data assigned to a member of an object that the analysis did
   not see being made, when nothing it follows names the object (`lib.shared.v = x`), or when
   the object was handed on before the assignment (kept in a list, passed to a call), so that it
   may be read through a name the analysis cannot connect.

Only code an entry reaches is part of the graph. The entries are followed again while a pass
still wrote something new into an object, so that what one handler keeps is seen by a handler
that was followed before it.

### What makes a node

The SDK's API is read by name, as named imports of `@consentedge/sdk` (also through a module of
the project that re-exports them). `src/sdk-api.ts` is the table; `test/units.test.ts` fails when
a name in it is not an export of the SDK. The section "What the analyzer relies on" of the SDK's
README is the other side of this contract.

| Code                                                                                                         | Node                                                                          |
| ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `readBody`, `readQuery`, `readHeader`, `readCookie`, `readParam`                                             | Input, labelled with the declaration                                          |
| `<table>.select`, `.first`                                                                                   | Input `store`, labelled with the declarations of the columns named            |
| `<kv>.get`, `<r2>.get`, `<queue>.receive`                                                                    | Input `store`, labelled with the store's declaration and all it depends on    |
| `declaration("<id>")(fn)`, `@declaration("<id>")`, also with the marker kept in a variable or a member first | Step, labelled with the declaration. Every argument leads into it             |
| `combine`, `field`                                                                                           | Step without a label of its own: a merge, a transformation                    |
| `open`, `label`                                                                                              | No node: an edge into the step they are called in                             |
| `respond`                                                                                                    | Output `response`, when labelled data goes in                                 |
| `new Response(…)`, `Response.json(…)`, a router's `c.json(…)`, `c.text`, `c.html`, `c.body`, `c.newResponse` | Output `response`, when data goes in: a response the code builds by itself    |
| `<table>.select`, `.first` with a condition that carries data                                                | Step `where`: the rows read and the values they were chosen by merge          |
| `throw` of a value that carries data, `Promise.reject` of one                                                | Step `throw`. Thrown out of its handler it keeps no label, so it is reported  |
| An assignment into an object that cannot be found again                                                      | Step `write` without a label, and the problem `untracked_write`               |
| `<table>.insert`, `.update`                                                                                  | One output `store` per column written, labelled with the column's declaration |
| `<kv>.put`, `<r2>.put`, `<queue>.send`                                                                       | Output `store`, labelled with the store's declaration                         |
| `outbound` in declaration code                                                                               | Output `host` from the step, and an input `external` into it                  |

A node carries its own labels and those of every node that leads into it.

**Labels where paths merge.** Code, a store or a host of a declaration may take data of that
declaration and of what it depends on. Data with another label that reaches it is the problem
`label_outside_reach`: the SDK refuses such a write at run time, and the check finds it before.
A step without a declaration of its own (`combine`, `field`, `where`) and a response may merge
any labels.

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
third argument of `readParam`. The request is known by where it comes from (the parameters of
the handlers), not by its type, so the analysis does not need the Worker's types.

**The setup and the SDK's callbacks.** The first argument of `withConsentedge` only configures
the SDK: handing it a binding (`db: env.DB`) is no read. The functions it gives the SDK to call
are code of the app and are followed: `session`, `organisationOf` and `onError` count for every
route, `deliverExport` for the scheduled entry. What `session` and `organisationOf` read by
themselves (the cookie header, the session table) is read for the SDK: with the option
`identity: "<declaration>"` these inputs carry that declaration and `sdk: true`. Without the
option they are reads around the SDK. `currentParty()` is an input of that declaration for the
entry that asks; the IDs are not followed further as data.

**The safety net.** After every entry was followed, the analyzer goes through every function of
the project that no entry was seen to reach. One that calls the SDK (other than the consent
query and its like), uses a store of the SDK, reads the request or the environment, calls
`fetch` or writes to the console is reported as the problem `unreached_code`: it has data paths
the graph does not hold, whatever the reason the analysis did not get there. A route whose
handler is no function is the problem `route_without_handler`. With a problem the check is
invalid. So a path the analysis cannot follow is reported and never silently left out.

Labelled data handed to `console.*` makes a node without a label: the label is dropped there.
Labelled data handed to the global `fetch` also makes an output `host`.

### Entries

- **Routers.** `new Hono()` from `hono`: `get`, `post`, `put`, `patch`, `delete`, `options`,
  `head`, `all`, `on`, `use`, `route`, `basePath`, also chained. Paths and prefixes must be
  string literals. `:id{[0-9]+}` loses its expression; a final optional `:id?` gives two entries.
  A middleware's inputs count for every route whose pattern can match a path the middleware's
  pattern matches, whatever the order of registration: patterns are compared by what they mean
  (a parameter matches any segment, a final `*` the rest), so `/users/:id/*` covers
  `/users/:uid/profile`, and a catch-all route takes the inputs of a middleware for `/api/*`.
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
- Values are followed through variables, parameters, results, object literals, destructuring
  (also as an assignment), elements of a list, members and fields written later, constructors,
  getters and setters, thrown values and promise rejections, a router's error handler, a
  router's `c.set`, `c.get` and `c.var`, declaration markers kept in a variable, and functions
  of a module reached through `await import("./module.ts")`.
- **A promise kept and handled later** is not connected to its handler: `const p = risky(x)`
  followed by `p.catch(fn)` on another line, or by `await p` inside a later `try`. The value is
  thrown where the promise is made. If nothing catches it there, it is reported as thrown out
  of its handler. It is never left out.
- **A function given to `new Promise(...)`** is not followed. One that calls the SDK, reads the
  request, calls `fetch` or logs is reported by the safety net.
- **A library's method called on an object the analysis did not see being made** counts as
  keeping its arguments in the variable the call names (`made.items.push(x)` is followed
  through `made`). If the object has another name by then, the data is not found through that
  name, and this is not reported: only assignments are (`untracked_write`). The same holds for
  a method of a library called on something no variable names (`lib.cache.set(k, x)`): what
  the library keeps is outside the graph.
- Objects are told apart by the place that makes them, not by instance: two instances of one
  class, or two objects made by one line, share what is written into them. A method of a
  library called on an object counts as keeping its arguments, also when it does not
  (`text.replace(a, b)`). Both can add an edge the code never takes; neither loses one.
- The party's IDs from `currentParty()` are not followed as data: the entry lists the identity
  declaration, the output that shows an ID does not carry its label.
- The safety net is syntactic. A function nobody reaches that does none of the things it looks
  for is not reported, and a parameter is taken for the request or `env` by its type or name.
- Flow inside a function is not ordered: a variable is the union of everything assigned to it.
- The condition of a table write (`update`, `delete`) is no edge.
- A step made by a marker that was kept in a variable is named by the call that applies it
  (`mark()`, then `mark()#2` in source order), not by the variable the step is assigned to.
  The form `declaration("<id>")(fn)` names it by that variable.
- The values of a table write that are not written as an object literal count for every
  column, so the check of labels (`label_outside_reach`) can then name a column the value
  never reaches.
- A router's error handler shares one node per place with every route of the router, so the
  response it builds carries the labels of what any of those routes throws.
- `app.notFound` is read as a middleware for every path.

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
| `invalid/<rule>/`     | Overlays that break one rule each: reads around the SDK, an unknown label, an ID that is no literal, a call that cannot be followed, a label dropped at the console, an assignment into an object that cannot be found again                                                                               |
| `follows/`            | The ways a value travels beyond plain assignment: setters (through the class, an interface and `Object.assign`), the value a promise rejects with, a router's error handler, a marker kept in a variable                                                                                                   |
| `forms/`              | The wrapper around an arrow function, a function expression and a declared function; the decorator; steps that call steps; an app without a router                                                                                                                                                         |
| `cross-module/`       | A value followed through four modules; the SDK re-exported by a module of the app; a mounted router; a middleware                                                                                                                                                                                          |

`test/inline.test.ts` writes small projects in the test, one for each thing the analysis follows
or finds. The CLI's tests run the commands on the same fixtures.

After changing `fixtures/clean`, run `node ../../../cli/bin/consentedge.js update` in it.
