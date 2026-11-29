# @consentedge/flow

Prototype of the flow framework. It treats data processing in a Worker as a chain of
source → processor → sink: every value that enters carries a label, code reaches the raw value
only inside a processor that declares its purpose, and sinks accept only what their declaration
allows.

**Status: a spike, not a product.** It exists to answer six questions about the design
(ceremony, compile errors, type-check cost, runtime cost, bundle size, step-by-step adoption).
The answers, with measurements and a recommendation, are in [FINDINGS.md](./FINDINGS.md). Nothing
else in the monorepo depends on this package.

## What it guarantees, and what it does not

- The raw value of a `Labelled` sits in a JavaScript private field. It cannot be read, logged,
  spread, cloned or serialised from outside the framework, at runtime, whatever the types say.
- A processor runs only if the label of every input permits its purpose and every subject in
  those labels is entitled to it (an injected `entitled(subject, purpose)` function).
- The compiler refuses a processor wired to data its purpose does not cover, a write to a store
  that names purposes the value does not permit, and definitions that contradict the manifest.
- It does **not** track what a processor's body does with the raw values it receives. A body that
  copies its input to a module variable, or calls the global `fetch`, defeats it. Types can be
  cast away; the runtime label check and the private field remain.

## Layout

| Path                                         | Content                                                                             |
| -------------------------------------------- | ----------------------------------------------------------------------------------- |
| `src/label.ts`                               | `Label`, the join rule, cohort collapse                                             |
| `src/labelled.ts`                            | `Labelled<T, P>`; `seal` and `reveal`, which the entry points do not export         |
| `src/lowering.ts`                            | The label of a lowering processor's output                                          |
| `src/envelope.ts`                            | The envelope (`{ v, label, data }`), its Valibot schema, `wrap` and `unwrap`        |
| `src/manifest-types.ts`                      | Type-level queries over a manifest constant (purposes, items, recipients, stores)   |
| `src/manifest-index.ts`                      | The same queries at runtime                                                         |
| `src/stores.ts`                              | Declarations of D1 tables, KV namespaces, queues, request bodies, external sources  |
| `src/read/`                                  | Sources: D1 rows, KV entries, queue messages, request bodies, `fetch`               |
| `src/write/`                                 | Sinks: D1 insert, KV put, queue send, response                                      |
| `src/log.ts`                                 | The log sink                                                                        |
| `src/processor-types.ts`, `src/processor.ts` | Processor definitions, the compile-time purpose check, the runner                   |
| `src/lineage.ts`                             | Lineage records and an in-memory recorder                                           |
| `src/reader.ts`, `src/read.ts`               | The read-only facade; entry point `@consentedge/flow/read`                          |
| `src/flow.ts`, `src/index.ts`                | The full facade; entry point `@consentedge/flow`                                    |
| `example/`                                   | A Worker with converted routes, a plain twin of one of them, and an untouched route |
| `test/`                                      | Tests, run in workerd against real local D1, KV and queues                          |
| `bench/`                                     | Runtime cost benchmark, run in workerd                                              |
| `measure/`, `scripts/`                       | Fixtures and scripts behind the numbers in FINDINGS.md                              |

## Use

```ts
// The manifest as a constant; its type under a name (an interface keeps compiler output short).
const constant = {
  v: 0,
  app: "example",
  commit: "4f1c2ab",
  purposes: [/* … */],
  stores: [/* … */],
  lowering: [],
} as const;
type Constant = typeof constant;
export interface AppManifest extends Constant {}
export const manifest: AppManifest = constant;

// Module scope: the definition, the stores, the processors.
const app = defineFlow(manifest, { recipients: { mailer: ["api.mailer.example"] } });

const users = app.d1("d1:users", {
  binding: "DB",
  table: "users",
  columns: { email: text("contact.email"), locale: text("profile.locale") },
  subject: (id) => `person:example/${id}`,
});

const send = app.processor({
  id: "newsletter.send",
  purpose: "example/newsletter",
  input: { email: "contact.email" },
  sink: "mailer",
  async run({ email }: { email: string }, ctx) {
    // `email` is the raw string here; ctx.fetch reaches the mailer's hosts only
    await ctx.fetch("https://api.mailer.example/send", { method: "POST", body: email });
  },
});

// Per request: the facade instead of `env`.
const flow = app.open(env, { entitled, record });
const user = await flow.get(users, id); // { email: Labelled<string, …>, locale: … }
if (user) await flow.run(send, { email: user.email }); // compile error if the purpose is not covered
```

`flow.run` resolves to the labelled output, or to `undefined` when the run was skipped because a
subject is not entitled. A list input (`run({ ids }: { ids: string[] })` fed with an array of
labelled values) leaves out the records of unentitled subjects and runs on the rest.

The facade's methods: `get`, `all`, `insert` (D1); `kvGet`, `kvPut`; `receive`, `send` (queues);
`body` (request body); `fetchFrom` (external source); `run`; `respond`; `log`.
`defineReader` gives a facade with the reading half only.

## Commands

```sh
pnpm --filter @consentedge/flow typecheck          # wrangler types for the example, then tsgo
pnpm --filter @consentedge/flow test               # workerd, real local bindings
pnpm --filter @consentedge/flow bench              # runtime cost, in workerd
pnpm --filter @consentedge/flow measure:ceremony   # line counts, plain against flow
pnpm --filter @consentedge/flow measure:types      # error text; tsgo and tsc check time; editor latency
pnpm --filter @consentedge/flow measure:bundle     # esbuild and wrangler dry-run sizes
```

`measure/errors/wrong-wiring.ts` does not compile on purpose and is outside the package's
`tsconfig.json`. `measure/types/generated/` and `measure/bundle/out/` are written by the scripts
and ignored by git.

## Rules for changes

- Protocol types (manifest, identifiers, data classes) come from `@consentedge/schema`. The
  manifest shape used here is `DeepReadonly<ManifestInput>`, not a copy.
- `seal`, `reveal`, `wrap` and `unwrap` must never be exported from `src/index.ts` or
  `src/read.ts`; a test checks it.
- Error messages and log lines name identifiers (purposes, stores, processors, subjects), never
  values.
- In `ProcessorSpec` and in the `d1` declaration the manifest lookups are written out instead of
  using the aliases in `manifest-types.ts`. That is deliberate: the compiler prints an alias with
  its arguments, and the first argument is the whole manifest.

## Choices the design does not settle

The design the prototype tested is a sketch that is not part of this repository; FINDINGS.md
restates what it needs from it. These are the prototype's own decisions. FINDINGS.md discusses the ones
that matter.

1. **Running a processor is `flow.run(processor, inputs)`**, not `processor(inputs)`. A bare call
   needs ambient per-request state (AsyncLocalStorage, or a module global that concurrent requests
   would share).
2. **Inputs are declared as `input: { name: "data.item" }`** and their value types come from the
   annotation of `run`'s parameter. `item("contact.email")` from the sketch cannot carry both a
   value type and a literal item name in one call.
3. **`output: "data.item"`** on a processor names what its output is. Without it a derived value
   could never be written to a store, because stores are declared by data item.
4. **Stores require all their purposes.** A write is accepted only if the value permits every
   purpose the store names for that item (the sketch says "one"). Rows read back are labelled from
   the schema alone, so "one" would hand out purposes the value never had.
5. **A label has a `lineage` member** (processor IDs in order), in addition to the sketch's six.
6. **Join of owners** takes the stricter one, `person` over `organisation` over `public`.
7. **Cohorts.** Default threshold 100 subjects. A cohort is named after the joined sources (or the
   lowering processor), its size is an upper bound, and it never expands again. Personal data of a
   cohort is refused as processor input, because its subjects cannot be checked.
8. **Lowering.** `to: "public"` removes subjects and sets class and owner to `public`; any other
   target turns the subjects into a cohort and `personal` into `confidential`. Purposes are kept.
9. **Skips.** One unentitled subject in a single-record input skips the whole run (`undefined`);
   in a list input it drops that record.
10. **Class and owner of a source's label** are the strictest among the purposes the store names
    for the item.
11. **The subject key is not a data item.** `get(store, key)` and `insert(store, key, row)` take
    it raw; `insert` refuses values about another subject.
12. **KV**: the value is the data as JSON, the metadata is `{ v, label }`. A label over KV's 1024
    bytes of metadata is refused.
13. **Envelope restore** rejects an envelope whose label does not permit every purpose the
    receiving store declares, and narrows the label to those purposes. The store's ID is added to
    the label's sources. A store may declare `unlabelled` to accept bare data with a default label.
14. **`ctx.fetch`** allows `https:` to the hosts configured for the declared recipient
    (`defineFlow(manifest, { recipients })`); the manifest names recipients but not their hosts.
15. **`respond`** allows class `public`, or a label whose subjects are exactly the requesting
    subject.
16. **Request body fields** are labelled with the purposes that declare `collect` on the item.
17. **Binding names are strings checked at runtime**, not against `Env`.
18. **Entitlements are memoised per facade**, that is per request or queue batch.

## Not built

- The lint rule that forbids naming raw bindings outside the framework. A test asserts it for the
  example's converted files by text search.
- R2 and Durable Object storage as sources and sinks.
- Per-field labels after the first processor (one label per record from there on, as the design
  says).
- Nullable columns, queries other than "by subject key" and "first n rows", updates and deletes.
- Erasure driven by lineage. The example stores lineage records in D1 and a test queries them by
  subject; nothing acts on them.
- Manifest generation: the manifest constant is written by hand here; the CLI would generate it.
