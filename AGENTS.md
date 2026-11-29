# Agent guide

consentedge is a pnpm monorepo for Cloudflare Workers. Status: pre-release, nothing deployed.

Read before changing behaviour:

- [PROTOCOL.md](PROTOCOL.md): what the parties exchange. Comments cite it as "protocol §N".
- [ARCHITECTURE.md](ARCHITECTURE.md): components, storage, flows, known limitations.
- [CONTRIBUTING.md](CONTRIBUTING.md): the workflows (schema change, new endpoint, new protocol
  field, declaration format).
- The README of every package you touch.

## Commands

Run from the repository root. The first four must pass before you finish.

```sh
pnpm install
pnpm lint           # oxlint + scripts/check-store-boundary.mjs
pnpm format         # oxfmt, writes; pnpm format:check only verifies
pnpm typecheck      # tsgo (@typescript/native-preview) in every package
pnpm test           # vitest run in every package
pnpm test:e2e       # core's dashboards with Playwright, then examples/app/e2e
```

`pnpm test:e2e` runs core and the example app under `wrangler dev`, driven by the real CLI. Run
it after a change that crosses packages. It needs the ports 8795 to 8799 and Chromium
(`pnpm --filter @consentedge/core exec playwright install chromium`).

One package: `pnpm --filter @consentedge/schema test` (or `typecheck`). One file:
`pnpm --filter @consentedge/schema exec vitest run test/grant.test.ts`.

After changing `workers/core/src/store/schema.ts`: `pnpm --filter @consentedge/core db:generate`.
After changing `packages/cli/src/format/schemas.ts`: `pnpm --filter @consentedge/cli schemas`.
After changing `examples/app/privacy/`: `pnpm --filter @consentedge/example-app privacy:build`.

## Layout

| Path                  | Package                    | Role                                                                |
| --------------------- | -------------------------- | ------------------------------------------------------------------- |
| `packages/schema`     | `@consentedge/schema`      | The protocol as types, Valibot schemas and pure functions           |
| `workers/core`        | `@consentedge/core`        | Core Worker (Hono, Drizzle on D1) and its two dashboards (Svelte 5) |
| `packages/sdk`        | `@consentedge/sdk`         | Integration kit runtime                                             |
| `packages/cli`        | `@consentedge/cli`         | init, check, build, push                                            |
| `packages/plugin-api` | `@consentedge/plugin-api`  | Extension interfaces                                                |
| `packages/flow`       | `@consentedge/flow`        | Flow framework prototype                                            |
| `examples/app`        | `@consentedge/example-app` | Demo Worker integrated with the SDK; end-to-end tests               |

There is no gate: `workers/gate` does not exist.

## Rules

1. **Protocol types come only from `@consentedge/schema`.** Do not redeclare event, manifest,
   policy version, token or API shapes, routes, header names, hashing or digest logic anywhere
   else. If the protocol needs something new, add it to the schema package with tests and
   describe it in `PROTOCOL.md`.
2. **Store access only inside `workers/core/src/store/`.** Nothing else in `workers/core/src` may
   import `drizzle-orm` or `drizzle-kit`, touch the D1 binding (`env.DB`) or name a D1 type.
   `pnpm lint` enforces it. The rest of core talks to the interface the store exports.
3. **No IP addresses and no user agents in records.** Events carry no free text either; the event
   schema is strict and must stay strict. Do not log request headers, query strings or tokens.
   Errors name paths, never received values.
4. **No fakes for bindings in tests.** Worker tests run in workerd through
   `@cloudflare/vitest-plugin` against real local D1, KV, queues, R2 and Durable Objects. No
   mocks of crypto: use WebCrypto.
5. **No shared secrets.** Authentication is asymmetric (protocol §9).
6. **No request path of an app depends on core being reachable.** In the SDK only
   `core-client.ts` sends requests to core.
7. The schema package is pure: WebCrypto and web APIs only, no `node:` imports, no I/O except an
   injected `fetch`.
8. **Never call an app from a request handler in core.** Enqueue; the queue consumer delivers.
9. **Migrations are append-only** and must work with the previous deployment's code: add first,
   remove in a later release. Do not edit files under `workers/core/drizzle/` by hand.
10. Where the protocol is silent, choose the simplest thing and record it in `PROTOCOL.md`.
11. Do not edit `.github/` unless asked. The workflows are synced from another repository.
12. Keep the documents true: when a change makes a sentence in a README, `PROTOCOL.md`,
    `ARCHITECTURE.md` or its "Known limitations" wrong, change the sentence in the same commit.

## Conventions

- TypeScript, ESM, strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
  `verbatimModuleSyntax`, `erasableSyntaxOnly`). Import with the `.ts` extension. No enums; use
  `as const` arrays and Valibot `picklist`.
- Packages reference each other with `workspace:*` and export source
  (`"exports": { ".": "./src/index.ts" }`). There is no build step in the monorepo, except core's
  dashboards (`pnpm --filter @consentedge/core build`, run by the scripts that need it).
- Tool versions live in the `catalog:` of `pnpm-workspace.yaml`. Add a dependency there first.
- Small files, one concern each. JSDoc on every export, naming the protocol section.
- Validation with Valibot. Optional members use `v.exactOptional`.
- Tests with Vitest, in `test/` beside `src/`. Import `test`, `expect` from `vitest`.
- Workers: `wrangler.jsonc` is generic; deployment values are variables. `worker-configuration.d.ts`
  is generated by `wrangler types` (run by `typecheck`) and is not committed.
- Errors over HTTP are `application/problem+json`; build them with `problem()` from the schema
  package.
- Commits follow Conventional Commits: `type(scope): summary`, scope is the package.
- Documents and comments: plain English, short sentences, no emojis.
