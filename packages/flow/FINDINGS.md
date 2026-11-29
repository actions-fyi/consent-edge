# Flow framework prototype: findings (spike S2)

Date: 2026-11-29. Prototype: `packages/flow/src`, about 2,100 lines. Example Worker:
`packages/flow/example`. Everything below was measured on this prototype; the command that
produces each number is named with it.

**Recommendation in one line: build the framework with compile-time purposes, in the slim form
prototyped here, with the design changes of section 8. The fallback (runtime labels with coarse
types) is not needed.** Section 9 gives the reasons and the conditions.

## How to read the numbers

- Machine: 4 virtual cores, Intel Xeon 2.30 GHz, Linux, Node 22.23.5. Other work was building and
  testing in the same working tree while these ran, so timings carry noise. Where two runs of the
  same thing are shown, their spread is that noise.
- Compilers: `tsgo` 7.0.0-dev.20260707.2 and `tsc` 6.0.3.
- Runtime: workerd 1.20261127.1 through `@cloudflare/vitest-plugin`, with the real local D1, KV
  and queue. **Local D1 is SQLite on the same machine. A deployed D1 query is slower, so every
  "against a D1 query" ratio below is an upper bound for the framework's share.**
- The clock inside workerd has a resolution of 1 ms. Operations are therefore timed in blocks of
  100 calls (I/O) or in loops of at least 150 ms (CPU).

## The six questions

| Question                | Acceptable result                                             | Result                                                                                                                                                                                                        | Met?                                                                            |
| ----------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Ceremony per processor  | About as short as the plain function, plus its declaration    | The plain function plus 6 lines of declaration. The route itself gets 4 lines shorter. One-time setup: about 100 lines, plus the manifest as a constant                                                       | Yes                                                                             |
| Compile errors readable | Names the missing purpose, not a wall of generics             | A wrong wiring is a two-line error whose second line names the missing purpose. Two walls of generics appeared and were removed by changing the prototype's types. Three warts remain                         | Yes, with warts                                                                 |
| Purpose type tractable  | No visible slowdown in the editor or in `tsgo` at 30 purposes | The number of purposes has no measurable effect: 3, 30 and 100 are the same within noise. The cost is per `flow.run` call: 0.03 to 0.06 ms in `tsgo`, 0.2 to 0.3 ms in `tsc`, 1.1 ms in the editor's re-check | Yes for `tsgo`. In the editor, only a file with hundreds of calls would show it |
| Runtime cost            | Small against a D1 query                                      | 2.2 to 2.7 µs per processor run. A local D1 point read takes 270 to 430 µs. Under 1 %                                                                                                                         | Yes                                                                             |
| Bundle size             | Small enough for the gate to use the read-only part           | Read-only part 7.0 kB gzipped (20.7 kB minified). Full framework 8.7 kB gzipped                                                                                                                               | Yes, but the split saves only 20 %                                              |
| Step-by-step adoption   | One route converted, the rest as it is                        | Shown: four converted routes, one plain twin and one untouched route in one Worker, sharing a database and a queue                                                                                            | Yes                                                                             |

## 1. Ceremony

`pnpm --filter @consentedge/flow measure:ceremony` counts non-empty lines between markers in
`example/src/plain.ts`, `processors.ts` and `newsletter.ts`.

| Piece                                 | Plain: lines (characters) | Flow: lines (characters) | Difference |
| ------------------------------------- | ------------------------- | ------------------------ | ---------- |
| compose (step one)                    | 4 (206)                   | 10 (446)                 | +6 lines   |
| deliver (step two, outbound request)  | 9 (295)                   | 15 (461)                 | +6 lines   |
| route (D1 read, step one, queue send) | 13 (655)                  | 9 (366)                  | −4 lines   |
| queue consumer (restore, step two)    | 4 (139)                   | 4 (161)                  | 0          |
| total                                 | 30                        | 38                       | +8 lines   |

Step one, plain:

```ts
function compose(email: string, locale: string, edition: Edition): Draft {
  const greeting = locale.startsWith("de") ? "Neu" : "New";
  return { to: email, locale, subject: `${greeting}: ${edition.title}` };
}
```

Step one, as a processor:

```ts
export const compose = app.processor({
  id: "newsletter.compose",
  purpose: "example/newsletter",
  input: { email: "contact.email", locale: "profile.locale", edition: "newsletter.edition" },
  output: "newsletter.draft",
  run({ email, locale, edition }: { email: string; locale: string; edition: Edition }): Draft {
    const greeting = locale.startsWith("de") ? "Neu" : "New";
    return { to: email, locale, subject: `${greeting}: ${edition.title}` };
  },
});
```

Step two, plain:

```ts
async function deliver(draft: Draft): Promise<number> {
  const response = await fetch(MAILER_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(draft),
  });
  if (!response.ok) throw new Error(`mailer answered ${response.status}`);
  return response.status;
}
```

Step two, as a processor:

```ts
export const deliver = app.processor({
  id: "newsletter.deliver",
  purpose: "example/newsletter",
  input: { draft: "newsletter.draft" },
  sink: "mailer",
  async run({ draft }: { draft: Draft }, ctx): Promise<number> {
    const response = await ctx.fetch(MAILER_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(draft),
    });
    if (!response.ok) throw new Error(`mailer answered ${response.status}`);
    return response.status;
  },
});
```

The body is unchanged in both cases. The declaration costs six lines: the wrapper (two), `id`,
`purpose`, `input`, and `output` or `sink`.

The route, plain:

```ts
export async function plainNewsletter(env: Env, id: string): Promise<Response> {
  if (!(await isEntitled(env.DB, userSubject(id), "example/newsletter"))) {
    return new Response(null, { status: 204 });
  }
  const user = await env.DB.prepare("SELECT email, locale FROM users WHERE id = ?1 LIMIT 1")
    .bind(id)
    .first<{ email: string; locale: string }>();
  if (!user) return new Response(null, { status: 404 });
  const edition = v.parse(EditionSchema, await (await fetch(EDITION_URL)).json());
  const draft = compose(user.email, user.locale, edition);
  await env.JOBS.send({ plain: true, draft }, { contentType: "json" });
  return new Response(null, { status: 202 });
}
```

The route, converted:

```ts
export async function newsletter(flow: ExampleFlow, id: string): Promise<Response> {
  const user = await flow.get(users, id);
  if (!user) return empty(404);
  const current = await flow.fetchFrom(edition, EDITION_URL);
  const draft = await flow.run(compose, { ...user, edition: current });
  if (!draft) return empty(204);
  await flow.send(jobs, draft);
  return empty(202);
}
```

The converted route is shorter because the entitlement check, the SQL and the validation moved
into the framework and the declarations.

What the table does not show:

- **One-time setup.** `example/src/app.ts` (48 lines: the definition, recipient hosts, four stores,
  one request input) and `example/src/open.ts` (54 lines: the entitlement hook and storing
  lineage). Every further table costs about five lines of declaration.
- **The manifest must exist as a TypeScript constant** (`example/src/manifest.ts`, 433 lines for
  30 purposes). A JSON import does not work. Checked: the compiler widens `"example/a"` to
  `string`, and `defineFlow` refuses the import. The CLI would have to emit a `.ts` file.
- The plain twin records no lineage and does not check the outbound host. The comparison is of
  code length, not of equal behaviour.

## 2. Compile errors

Two kinds of evidence:

- `test/types.test.ts` has 25 `// @ts-expect-error` lines. Each is a wrong wiring or a wrong
  definition that `tsgo` must refuse; `pnpm typecheck` fails if any of them compiles.
- `measure/errors/wrong-wiring.ts` has twelve mistakes and is compiled by
  `pnpm --filter @consentedge/flow measure:types`. The text below is the unedited output of
  `tsgo --pretty false`, with the file name shortened to `w.ts`. `tsc` 6.0.3 prints the same
  errors at the same positions; only the order of the union members differs.

### A wrong wiring at a call site

The column permits ten purposes; the processor works for an eleventh:

```ts
return flow.run(audit, { email: user!.email }); // audit: purpose "example/audit-log"
```

```
w.ts(26,28): error TS2322: Type 'Labelled<string, "example/account" | "example/billing" | "example/invoices" | "example/newsletter" | "example/onboarding" | "example/password-reset" | "example/product-updates" | "example/security-alerts" | "example/support" | "example/surveys">' is not assignable to type 'Labelled<string, "example/audit-log">'.
  Type '"example/audit-log"' is not assignable to type '"example/account" | "example/billing" | "example/invoices" | "example/newsletter" | "example/onboarding" | "example/password-reset" | "example/product-updates" | "example/security-alerts" | "example/support" | "example/surveys"'.
```

A value that permits 29 of the 30 purposes, but not the processor's:

```
w.ts(32,50): error TS2322: Type 'Labelled<string, "example/ab-testing" | "example/abuse-reports" | "example/account" | "example/audit-log" | "example/billing" | "example/crash-reports" | "example/data-export" | ... 21 more ... | "example/webinars">' is not assignable to type 'Labelled<string, "example/newsletter">'.
  Type '"example/newsletter"' is not assignable to type '"example/ab-testing" | "example/abuse-reports" | "example/account" | "example/audit-log" | "example/billing" | "example/crash-reports" | "example/data-export" | "example/feature-flags" | ... 20 more ... | "example/webinars"'.
```

The second step of a chain, fed with something that permits less than it needs:

```
w.ts(45,50): error TS2322: Type 'Labelled<{ [x: string]: number; }, "example/usage-stats">' is not assignable to type 'Labelled<Record<string, number>, "example/billing">'.
  Type '"example/billing"' is not assignable to type '"example/usage-stats"'.
```

**Does it name the missing purpose? Yes.** The error sits on the offending property. Its first
line ends with the purpose the processor needs (`Labelled<string, "example/newsletter">`). Its
second line begins with that purpose and says it is not among those the value permits. No
framework type other than `Labelled` appears. The price is length: the value's permitted purposes
are printed as a union. The ten-member union above is printed in full; the compiler abbreviates
the 29-member one (`... 21 more ...`), so the line is long but stops growing.

Sinks read the same way:

```
w.ts(50,25): error TS2345: Argument of type 'Labelled<{ to: string; locale: string; subject: string; }, "example/billing">' is not assignable to parameter of type 'Labelled<{ to: string; locale: string; subject: string; }, "example/newsletter">'.
  Type '"example/newsletter"' is not assignable to type '"example/billing"'.
w.ts(56,37): error TS2322: Type 'Labelled<string, "example/newsletter">' is not assignable to type 'Labelled<string, "example/account" | "example/billing" | "example/invoices" | "example/newsletter" | "example/onboarding" | "example/password-reset" | "example/product-updates" | "example/security-alerts" | "example/support" | "example/surveys">'.
  Type '"example/account" | "example/billing" | "example/invoices" | "example/newsletter" | "example/onboarding" | "example/password-reset" | "example/product-updates" | "example/security-alerts" | "example/support" | "example/surveys"' is not assignable to type '"example/newsletter"'.
    Type '"example/account"' is not assignable to type '"example/newsletter"'.
```

The last one is a D1 write of a value that permits one purpose into a column that names ten. It
names only the first missing purpose, `example/account`, not all nine.

### A wrong definition

```
w.ts(63,12): error TS2322: Type '"contact.email"' is not assignable to type '"profile.locale" | "usage.locale_counts"'.
w.ts(72,3): error TS2322: Type '"sms-gateway"' is not assignable to type '"mailer"'.
w.ts(81,13): error TS2353: Object literal may only specify known properties, and 'to' does not exist in type 'NotListedAsLoweringInManifest<"stats.unlisted">'.
w.ts(90,51): error TS2349: This expression is not callable.
  Type 'ProcessorDeclaresNoSink' has no call signatures.
w.ts(96,30): error TS2322: Type 'string' is not assignable to type 'Labelled<string, "example/newsletter">'.
w.ts(102,3): error TS2322: Type '"example/marketing"' is not assignable to type '"example/ab-testing" | "example/abuse-reports" | "example/account" | "example/audit-log" | "example/billing" | "example/crash-reports" | "example/data-export" | "example/feature-flags" | ... 21 more ... | "example/webinars"'.
w.ts(108,30): error TS2345: Argument of type '"d1:orders"' is not assignable to parameter of type '"d1:users" | "http:edition" | "kv:stats" | "queue:newsletter-jobs"'.
w.ts(112,14): error TS2322: Type 'Column<string, "contact.phone">' is not assignable to type 'Column<unknown, "contact.email" | "profile.locale">'.
  Type '"contact.phone"' is not assignable to type '"contact.email" | "profile.locale"'.
```

In order: an item the purpose does not declare; a recipient the purpose does not declare; lowering
without being listed in the manifest; `ctx.fetch` without a sink; a raw value where a labelled
one is required; a purpose the manifest does not have; a store it does not have; a column tagged
with an item the store does not hold.

### Where it was not readable, and what fixed it

Both problems were real walls of generics in the first version of the prototype.

1. **Type aliases print their arguments, and the first argument is the manifest.** With
   `input: { [K in keyof In]: ItemsOf<M, Pur> }` the "item not declared" error read:

   ```
   error TS2322: Type '"contact.email"' is not assignable to type 'ItemsOf<{ readonly v: 0; readonly app: "example"; readonly commit: "4f1c2ab"; readonly purposes: readonly [{ readonly id: "example/account"; readonly class: "personal"; readonly owner: "person"; readonly instrument: "contract"; readonly optional: false; readonly revision: 1; readonly data: { ...; }; readonly recipie...'.
   ```

   Fix: write the lookup out in the definition's type (`keyof DeclarationOf<M, Pur>["data"] &
   string`) instead of going through an alias. The same was done for recipients, purposes, stores
   and column items. The real framework has to keep this rule, and it is easy to break.

2. **Hover text started with the whole manifest**: `Flow<{ readonly v: 0; readonly app:
   "example"; … readonly purposes: readonly [{ … }, ... 28 more ..., { … }]; … }>.run<…>`, 1,658
   characters. Fix: give the manifest's type a name with an interface
   (`interface AppManifest extends Constant {}`). Hover now starts `Flow<AppManifest>.run<…>`. It
   is still 1,245 characters, because the inferred inputs print their purpose unions in full.

Warts that remain:

- **A collateral error.** When one member of a processor definition is wrong and `run` uses `ctx`,
  the compiler also reports `run`, because it falls back to `unknown` inputs once inference has
  failed:

  ```
  w.ts(73,3): error TS2322: Type '({ email }: { email: string; }, ctx: SinkContext) => Promise<Response>' is not assignable to type '(input: { email: unknown; }, ctx: SinkContext) => unknown'.
    Types of parameters '__0' and 'input' are incompatible.
      Type '{ email: unknown; }' is not assignable to type '{ email: string; }'.
        Types of property 'email' are incompatible.
          Type 'unknown' is not assignable to type 'string'.
  ```

  The real error (`"sms-gateway"` is not `"mailer"`) is printed one line above it.

- **Lowering and a missing sink** are reported through marker types
  (`NotListedAsLoweringInManifest<"stats.unlisted">`, `ProcessorDeclaresNoSink`). The name carries
  the message. The sentence around it ("may only specify known properties", "not callable") does
  not.
- **Long unions.** With 30 purposes, errors and hovers carry unions of up to 30 string literals.

### What the types do not check

- **Data items.** Only purposes are in the type. `flow.run(profile, { email: user.locale, … })`
  compiles, because both columns permit `example/account`. It is refused at runtime with
  `item_not_carried`. Tracking categories in the type as well would double the generics, and I
  would not do it.
- **Entitlement.** It depends on the subject and is checked at runtime only, by design.
- **What a processor's body does.** A body can call the global `fetch`, or copy its input out.
- **Anything after a cast.** `as never` gets any value into any processor. The runtime check on
  the label then refuses it (`purpose_not_permitted`). Tests cover this.

## 3. Tractability with 30 purposes

`pnpm --filter @consentedge/flow measure:types` generates projects of one shape: a manifest with
3, 30 or 100 purposes, 60 definitions, and routes that each do a D1 read and a two-step chain
(two `flow.run` calls). It also generates the same routes written plainly: functions on raw
values, and an entitlement check by hand. All projects include the generated Workers runtime
types, which account for most of the base time. Wall time is the median of five runs; check time
and counts are from `--extendedDiagnostics`.

| Project | Purposes | Routes (two calls each) | tsgo wall | tsgo check | tsc wall | tsc check | tsc types | tsc instantiations | tsc memory |
| ------- | -------- | ----------------------- | --------- | ---------- | -------- | --------- | --------- | ------------------ | ---------- |
| plain   | -        | 300                     | 347 ms    | 0.168 s    | 1654 ms  | 1.00 s    | 24,499    | 87,662             | 128,491 K  |
| flow    | 3        | 300                     | 336 ms    | 0.181 s    | 1770 ms  | 1.44 s    | 30,566    | 120,498            | 123,333 K  |
| flow    | 30       | 300                     | 418 ms    | 0.192 s    | 1930 ms  | 1.41 s    | 31,728    | 128,483            | 122,279 K  |
| flow    | 100      | 300                     | 450 ms    | 0.251 s    | 1826 ms  | 1.35 s    | 34,951    | 162,761            | 137,140 K  |
| plain   | -        | 3000                    | 454 ms    | 0.242 s    | 2307 ms  | 1.62 s    | 29,899    | 87,662             | 178,539 K  |
| flow    | 3        | 3000                    | 760 ms    | 0.347 s    | 3840 ms  | 3.40 s    | 89,966    | 406,698            | 264,775 K  |
| flow    | 30       | 3000                    | 714 ms    | 0.520 s    | 3529 ms  | 3.06 s    | 91,128    | 414,683            | 247,155 K  |
| flow    | 100      | 3000                    | 718 ms    | 0.434 s    | 3854 ms  | 3.76 s    | 94,351    | 448,961            | 259,739 K  |

Reading it:

- **The number of purposes does not matter.** 3, 30 and 100 purposes differ by less than the noise
  between runs: at 3,000 routes the 3-purpose project has the slowest `tsgo` wall time of the
  three. Instantiations grow by 10 % from 3 to 100 purposes at 3,000 routes. The feared blow-up of the purpose
  union does not happen.
- **The cost is per call.** Going from 600 to 6,000 `flow.run` calls costs `tsgo` 0.27 to 0.42 s
  of wall time, against 0.11 s for the plain project: 0.03 to 0.06 ms per call. It costs `tsc`
  1.65 to 2.4 s of check time, against 0.62 s: 0.2 to 0.3 ms per call. Each call adds about 11
  types and 53 instantiations. The plain project's instantiations do not grow at all.
- **Fixed cost.** At 30 purposes, loading the framework's types adds about 7,000 types and 41,000
  instantiations. In `tsgo` at 300 routes that is between nothing and 0.1 s.
- For a project the size of the example (a handful of processors), `tsgo` takes the same time with
  and without the framework, within noise.

The editor, measured through the language service of TypeScript 6.0.3 by the same script, on the
300-route projects:

| Operation                                                                       | plain  | flow, 30 purposes                           |
| ------------------------------------------------------------------------------- | ------ | ------------------------------------------- |
| First semantic diagnostics of one file (cold)                                   | 611 ms | 633 ms                                      |
| Semantic diagnostics of a file with 100 routes (200 calls), after an edit to it | 56 ms  | 273 ms                                      |
| The same, after an edit to the file with the 60 definitions                     | 34 ms  | 267 ms                                      |
| Completions inside `purpose: "…"`, after an edit                                | -      | 106 ms; 30 entries, the manifest's purposes |
| Hover on a `flow.run` call, after an edit                                       | -      | 142 ms                                      |

**This is the one place where the framework is visibly slower: re-checking a file costs about
1.1 ms per `flow.run` call in it.** A file with 200 calls takes 273 ms instead of 56 ms. A file
with ten calls would take about 10 ms more than its plain twin, which nobody sees. The acceptable
result ("no visible slowdown") holds for files of ordinary size and fails for a file with several
hundred calls. Such a file would be unusual.

Not measured: the editor on a real, large application, and the language server of `tsgo`.

## 4. Runtime cost

`pnpm --filter @consentedge/flow bench` (`bench/cost.bench.ts`), in workerd with the local D1.

CPU cost of the framework's own steps, without I/O, median of seven runs:

| Step                                                                                           | Time per call                      |
| ---------------------------------------------------------------------------------------------- | ---------------------------------- |
| Plain function call (baseline)                                                                 | 0.04 µs                            |
| Opening a facade (once per request)                                                            | 0.12 µs                            |
| Join of three labels                                                                           | 1.12 µs                            |
| `flow.run`, two inputs, entitlement memoised                                                   | 2.17 µs                            |
| `flow.run`, two inputs, on a fresh facade (the entitlement hook is called; it answers at once) | 2.28 µs                            |
| `flow.run`, three inputs from two sources                                                      | 2.70 µs                            |
| Envelope: wrap and `JSON.stringify`                                                            | 1.00 µs                            |
| Envelope: validate with Valibot and restore                                                    | 1.92 µs                            |
| 1,000 labelled records into one lowering processor (1,000 entitlement lookups, one join)       | 712 µs, which is 0.7 µs per record |

Against D1, as the mean per call over blocks of 100 calls:

| Operation                                                        | Median block | Fastest to slowest block |
| ---------------------------------------------------------------- | ------------ | ------------------------ |
| D1 point read, raw binding                                       | 420 µs       | 330 to 680               |
| D1 point read through the facade (two labelled columns)          | 430 µs       | 360 to 810               |
| D1 read of 1,000 rows, raw binding                               | 1,670 µs     | 1,630 to 1,690           |
| D1 read of 1,000 rows through the facade (2,000 labelled values) | 1,930 µs     | 1,790 to 2,010           |
| `POST /newsletter/:id`, plain                                    | 2,060 µs     | 1,700 to 2,470           |
| `POST /newsletter/:id`, converted, lineage discarded             | 2,220 µs     | 2,020 to 2,600           |
| `POST /newsletter/:id`, converted, lineage stored in D1          | 3,330 µs     | 2,750 to 4,120           |

An earlier run of the same benchmark on the same machine gave 270 and 320 µs for the two point
reads, and 1,880, 2,140 and 3,190 µs for the three routes. The noise between blocks is larger
than the framework's share of a single read.

Reading it:

- **A processor run costs 2 to 3 µs. That is under 1 % of one local D1 point read** (270 to
  430 µs), and less of a deployed one. Labelling costs about 0.13 µs per value: 260 µs, or 16 %,
  on a 1,000-row read.
- The converted route is 160 to 260 µs (8 to 14 %) slower than the plain one, with the same number
  of I/O operations. The ranges of the blocks overlap, so this is at the edge of what the
  benchmark resolves. Part of it is not CPU: the facade's query also selects the subject key, and
  the queue message carries the label.
- **The expensive part is not the framework but what the design asks it to keep. Storing lineage
  costs one more D1 write per request, about 1.1 ms here. That is about two hundred times all
  the framework's CPU in the request.** The example writes it synchronously at the end of the request,
  which is the worst case.
- **The entitlement check is one hook call per subject.** With the example's hook (one D1 query
  per call), a list of 1,000 records means 1,000 queries. The 712 µs above is with a hook that
  answers at once. The hook needs a batch form before list inputs are usable at any size.

## 5. Bundle size

`pnpm --filter @consentedge/flow measure:bundle`: esbuild 0.28, bundled, minified, ESM; gzip
level 9. The last four columns say where the minified bytes come from.

| Bundle                                                                            | Minified     | Gzipped     | flow     | schema package | valibot | example and manifest |
| --------------------------------------------------------------------------------- | ------------ | ----------- | -------- | -------------- | ------- | -------------------- |
| Labels only (`Labelled`, `join`)                                                  | 1.35 kB      | 0.70 kB     | 1.29 kB  | 0              | 0       | 0                    |
| **Read-only part, everything it exports**                                         | **20.65 kB** | **7.01 kB** | 8.74 kB  | 3.48 kB        | 8.04 kB | 0                    |
| Read-only part as a gate would use it (one queue, one KV namespace, the manifest) | 26.45 kB     | 7.27 kB     | 7.50 kB  | 3.48 kB        | 8.03 kB | 7.43 kB              |
| **Full framework, everything it exports**                                         | **26.36 kB** | **8.72 kB** | 14.38 kB | 3.49 kB        | 8.04 kB | 0                    |
| Full framework, valibot external                                                  | 19.72 kB     | 6.80 kB     | 14.69 kB | 4.58 kB        | 0       | 0                    |
| The 30-purpose manifest constant alone                                            | 7.08 kB      | 0.87 kB     | 0        | 0              | 0       | 7.06 kB              |
| Example Worker, plain and legacy routes only                                      | 4.76 kB      | 1.94 kB     | 0        | 0              | 3.17 kB | 1.56 kB              |
| Example Worker, all routes                                                        | 38.07 kB     | 10.89 kB    | 14.04 kB | 3.49 kB        | 8.51 kB | 12.00 kB             |

Cross-check: `wrangler deploy --dry-run --minify` on the example Worker reports
`Total Upload: 40.49 KiB / gzip: 11.98 KiB`.

Reading it:

- **The read-only part is 7.0 kB gzipped.** That is small for a Worker, and small enough for the
  gate.
- **The split buys little: the read-only part is 20 % smaller than the full framework.** More than
  half of it (11.5 of 20.7 kB) is not flow code. It is the validation of the envelope: valibot,
  and the identifier schemas of the schema package. An envelope check written by hand would make
  the read-only part roughly half as large, but it would duplicate the schema package's identifier
  rules, which the repository forbids. Not done, and the "half" is an estimate, not a measurement.
- Converting the example's routes added 33 kB minified (9 kB gzipped) to its Worker. 7 kB of that
  is the manifest constant.

## 6. Step-by-step adoption

The example is one Worker (`example/src/index.ts`) with:

- four converted routes that receive the facade and never see `env`
  (`POST /newsletter/:id`, `PUT /users/:id`, `GET /me/:id`, `POST /stats`);
- `POST /plain/newsletter/:id`, the newsletter route written on raw bindings;
- `GET /legacy/users/:id`, untouched, reading the same table through `env.DB`.

`test/example.test.ts` runs them side by side against one local database. The queue carries the
converted route's envelopes and the plain route's bare messages at the same time, and the consumer
tells them apart. A store can also declare a default label for bare data (`unlabelled`), so that a
converted consumer can read what an unconverted producer sent.

What converting one route took: the manifest as a constant, five lines of declaration per store
the route touches, the processors, and one call to open the facade. Nothing else in the Worker
had to change. Test fixtures did not change either: they still write through the raw binding.

What makes adoption harder than that suggests:

- **Nothing stops converted code from reaching for `env`.** The lint rule the design names is not
  built. A test asserts, by text search, that the two converted files name neither `env`, nor a
  binding, nor a bare `fetch(`.
- **A raw value cannot enter except through a declared source.** There is no way to label a value
  that unconverted code computed. Route parameters and the authenticated identity get in as plain
  arguments (`flow.get(users, id)`). That works for keys and is not possible for data.
- **A labelled value cannot leave except through a sink or a processor.** Calling an existing
  helper with a labelled value means wrapping the helper in a processor first. This is the design
  working as intended, and it is where the conversion effort goes.
- **A converted write needs the whole store's purposes.** It requires values that permit every
  purpose the store names. A plain write to the same table is checked by nothing.

## 7. Where the design did not hold

At these points the design document, taken literally, either could not be built or would have
been unsound. The prototype resolved each as described. Each is a decision for the maintainer.

1. **"Writes accept labelled values whose purposes include one the column names" is unsound.**
   Rows are labelled on read from the schema tags alone, with every purpose the column names. A
   value that permits one of them would, once written and read back, permit all of them. The
   prototype requires all, which is also the protocol's rule for derived stores. The alternative
   is to store a label per row.
2. **Types and labels can disagree at every boundary.** The type of a restored value is whatever
   the receiving code declares. The label is whatever was written. The prototype rejects an
   envelope that does not permit all declared purposes, narrows the label to them, and checks the
   label again before every processor run. The runtime check is not optional.
3. **A bare call, `await sendNewsletter({ email })`, has no access to the request's entitlements,
   bindings or lineage.** It would need ambient state: AsyncLocalStorage, or a module global that
   concurrent requests in one isolate would share. The prototype uses
   `flow.run(processor, inputs)`.
4. **`item("contact.email")` cannot carry a value type and a literal item name at once.**
   TypeScript infers all of a call's type arguments or none. The prototype takes item names as
   strings in `input`, and value types from the annotation of `run`'s parameter.
5. **Derived values have no data item.** Stores are declared by item, and the join rule gives an
   output only the items of its inputs. A draft could therefore not be written to the queue that
   holds drafts. The prototype adds `output: "newsletter.draft"`.
6. **Cohort collapse and the entitlement check contradict each other.** Once subjects collapse
   into a cohort, they cannot be checked one by one. The prototype refuses personal data of a
   cohort as processor input. The consequence: a lowering processor must receive its records one
   by one, each with its own label, and the collapse only ever happens to outputs. The design's
   own counting example is built that way here. The collapse also discards exactly the lineage
   that erasure needs.
7. **"Subjects without it are skipped" needs a shape.** In a list input, a record can be dropped.
   For a single record the whole run is skipped; the caller gets `undefined` and has to handle it.
8. **A label does not fit into KV metadata.** KV allows 1,024 bytes of metadata. A label with one
   subject takes about 280 bytes as JSON. With the example's subject IDs, about 30 subjects fit;
   the prototype refuses the write beyond that.
9. **The manifest names recipients but not their hosts.** "Host must be a recipient the purpose
   declares" therefore needs a second source of truth. The prototype takes hosts in `defineFlow`.
10. **The purposes in a runtime label are constant per store and item.** They say nothing the
    manifest does not already say, and the type carries the same fact. What only the runtime label
    knows is subjects, sources and lineage.
11. **Lineage has to be stored somewhere, and that costs a write** (section 4).
12. **Entitlements are decided once per request** in the prototype: they are memoised per facade.
    A withdrawal that arrives while a request runs takes effect at the next one. Across the queue
    hop the check is made again at the other end; a test covers a withdrawal between the two
    steps.

## 8. Design changes I would make

1. Make `flow.run(processor, inputs)` the way to run a processor, and say so in the design.
2. Declare inputs as `input: { name: "data.item" }`, and drop `item()`.
3. Add `output: "data.item"` to processors.
4. State the store rule as "a write must permit all purposes the store names for the item".
5. Keep purposes in the type and in the manifest. Consider dropping them from the runtime label
   and the envelope, and checking the label's sources against the manifest instead. That would
   remove the "type and label disagree" case of point 2 above. Not prototyped.
6. Make the entitlement hook take a batch: `entitled(subjects, purpose)`.
7. Define cohorts as a form for outputs: allowed on outputs and for non-personal data, refused as
   input for personal data. Say what happens to erasure for a collapsed output.
8. For KV, put the envelope in the value, not the label in the metadata.
9. Put recipient hosts into the manifest or the catalogue.
10. Add an explicit way to label a value at the edge (a declared in-memory source), for data that
    unconverted code computed. Without it, adoption stalls at the first shared helper.
11. Record lineage outside the request path (`waitUntil`, or a queue), and decide whether it is
    kept per run or per subject.
12. Generate the manifest as a TypeScript module, with an interface as the name of its type.
13. Write down two rules for the framework's own types. First: no alias that takes the manifest as
    an argument may appear in a public signature. Second: every public generic is exercised by an
    error fixture like `measure/errors/wrong-wiring.ts`, compiled in CI, with the expected text
    checked.
14. Build the lint rules together with the framework, not after it: no `env`, no bindings and no
    global `fetch` in converted files and in processor bodies.
15. Give `respond` a notion of audience. "The requesting subject's own data, or public data" has
    no place for the members of an organisation, or for an aggregate shown to an operator.

## 9. Recommendation

**Build the full framework: runtime labels plus compile-time purposes. Do not fall back to coarse
types.**

Why:

- The condition for the fallback is "if the types do not stay readable". They stay readable. A
  wrong wiring produces a two-line error on the offending property, and the error names the
  missing purpose. The two walls of generics came from how the prototype wrote its types, and both
  were fixed without changing the design.
- The purpose type is tractable. The number of purposes has no measurable effect up to 100. The
  cost is a constant per call: invisible in `tsgo`, and visible in the editor only in files with
  hundreds of calls.
- The compile-time check is cheap to have. It is one phantom type parameter on `Labelled`, 132
  lines of processor types and 95 lines of manifest queries. It adds nothing to the bundle and
  nothing at runtime.
- It catches the mistake that matters most, using data for a purpose its source does not cover,
  while the code is being written. It also gives completion for the manifest's purposes, items
  and recipients. The fallback would find the same mistake only when the code runs with real
  data.

Conditions:

- **The runtime check stays.** The types are an early warning, not the enforcement. Every
  boundary, every cast and every entitlement is decided at runtime. Without those checks the
  prototype would be unsound.
- **Keep the types this slim.** Purposes only. Do not add data items, sources or subjects to the
  type. The measurements say nothing about that, and every added parameter appears in every error.
- **Settle four points of section 7 first**: 1 (the store rule), 3 (how a processor is run),
  6 (cohorts against entitlement) and 11 (where lineage is stored). They change the public API.
- The lint rules are part of the framework. Without them the facade is a convention.

What this spike does not show: behaviour on a real application's code base; the editor with the
language server of `tsgo`; cost against a deployed D1; R2 and Durable Objects; erasure actually
driven by lineage.
