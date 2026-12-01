# Agent guide

consentedge is a pnpm monorepo for Cloudflare Workers. Status: pre-release, nothing deployed.

Read before changing behaviour:

- [PROTOCOL.md](PROTOCOL.md): what the parties exchange. Comments cite it as "protocol §N".
- [ARCHITECTURE.md](ARCHITECTURE.md): components, storage, flows, known limitations.
- [CONTRIBUTING.md](CONTRIBUTING.md): the workflows (schema change, new endpoint, new protocol
  field, the `PRIVACY.md` format, the data graph).
- The README of every package you touch.

## Commands

Run from the repository root. The first four must pass before you finish.

```sh
pnpm install
pnpm lint           # oxlint + scripts/check-store-boundary.mjs
pnpm format         # oxfmt, writes; pnpm format:check only verifies
pnpm typecheck      # tsgo (@typescript/native-preview) in every package
pnpm test           # vitest run in every package
pnpm test:e2e       # Playwright: core's dashboards, the middleware, then examples/app/e2e
```

`pnpm test:e2e` runs three suites under `wrangler dev`, one after another. The last one is the
example app behind the real middleware and the real core, with the real CLI. Run it after a
change that crosses packages. It needs the ports 8785 to 8787 and 8795 to 8799, and Chromium
(`pnpm --filter @consentedge/core exec playwright install chromium`). Environment variables move
the ports; the README of each package names them.

One package: `pnpm --filter @consentedge/schema test` (or `typecheck`). One file:
`pnpm --filter @consentedge/schema exec vitest run test/grant.test.ts`.

After changing `workers/core/src/store/schema.ts`: `pnpm --filter @consentedge/core db:generate`.
After changing `workers/gate/page/`: `pnpm --filter @consentedge/gate page`.
After changing `examples/app/PRIVACY.md` or the data paths of the example app:
`pnpm --filter @consentedge/example-app privacy:update`.
After changing `packages/sdk/test/support/PRIVACY.md`: `pnpm --filter @consentedge/sdk fixture`.
After changing `packages/analyzer/fixtures/clean`: run
`node ../../../cli/bin/consentedge.js update` in that directory.
After changing the pinned `@c15t/schema`: `pnpm --filter @consentedge/schema regions`.

## Layout

| Path                  | Package                    | Role                                                                |
| --------------------- | -------------------------- | ------------------------------------------------------------------- |
| `packages/schema`     | `@consentedge/schema`      | The protocol as types, Valibot schemas and pure functions           |
| `workers/core`        | `@consentedge/core`        | Core Worker (Hono, Drizzle on D1) and its two dashboards (Svelte 5) |
| `workers/gate`        | `@consentedge/gate`        | The middleware Worker in front of a site, and its page scripts      |
| `packages/sdk`        | `@consentedge/sdk`         | The runtime an app embeds: labels, declaration code, local records  |
| `packages/analyzer`   | `@consentedge/analyzer`    | Builds the data graph of a TypeScript app                           |
| `packages/cli`        | `@consentedge/cli`         | init, check, update. Talks to no server                             |
| `packages/plugin-api` | `@consentedge/plugin-api`  | Extension interfaces                                                |
| `examples/app`        | `@consentedge/example-app` | Demo Worker integrated with the SDK; end-to-end tests of the system |

The gate is the middleware: `workers/gate` is in front of every site, and only it serves the
consent page. An app with the SDK owns its policy (`PRIVACY.md`, served by the app). Nothing
connects a repository to core.

## Rules

1. **Protocol types come only from `@consentedge/schema`.** Do not redeclare event, policy,
   declaration, policy version, proof, token, graph, route map or API shapes, routes, header and
   cookie names, hashing, digest logic or decisions anywhere else. If the protocol needs
   something new, add it to the schema package with tests and describe it in `PROTOCOL.md`.
2. **Store access only inside `workers/core/src/store/`.** Nothing else in `workers/core/src` may
   import `drizzle-orm` or `drizzle-kit`, touch the D1 binding (`env.DB`) or name a D1 type.
   `pnpm lint` enforces it. The rest of core talks to the interface the store exports.
3. **No IP addresses and no user agents in records.** Events carry no free text either; the event
   schema is strict and must stay strict. Do not log request headers, query strings, cookies or
   tokens. Errors name paths, never received values. The proof of consent is the interaction on
   the consent page, never a fingerprint of the client. A holding and a deletion task name
   where data went and a reference to find it, never the value.
4. **No fakes for bindings in tests.** Worker tests run in workerd through
   `@cloudflare/vitest-plugin` against real local D1, KV, queues, R2 and Durable Objects. No
   mocks of crypto: use WebCrypto.
5. **No shared secrets.** Authentication is asymmetric (protocol §10).
6. **No request path of an app depends on core being reachable.** In the SDK only
   `core-client.ts` sends requests to core. In the middleware no page view waits for core: it
   decides from signed state and cached documents, and reports after the response.
7. The schema package is pure: WebCrypto and web APIs only, no `node:` imports, no I/O except an
   injected `fetch`.
8. **Never call an app from a request handler in core.** Enqueue; the queue consumer delivers.
9. **Migrations are append-only** and must work with the previous deployment's code: add first,
   remove in a later release. Do not edit files under `workers/core/drizzle/` by hand.
10. Where the protocol is silent, choose the simplest thing and record it in `PROTOCOL.md`.
11. Do not edit `.github/` unless asked. The workflows are synced from another repository.
12. Keep the documents true: when a change makes a sentence in a README, `PROTOCOL.md`,
    `ARCHITECTURE.md` or its "Known limitations" wrong, change the sentence in the same commit.
13. **The middleware never trusts the app's response.** It checks the processed declarations
    against the route map and the party's entitlements, and every cookie, script tag and host
    against the declarations the party consented to. Do not add a path around these checks.
14. **Change detection is the structural difference of the one data graph.** `diffGraph` and
    `detectDrift` in the schema package are the only mechanism. Do not write a detector for a
    particular kind of change in the analyzer, the CLI or anywhere else. Examples of drift are
    examples of the one rule, not a list of features.
15. **Nothing connects a repository to core.** No CI push, no token for a repository, no
    manifest. The policy reaches core because the app serves it and the middleware reads it.
16. **Only consentedge fills template variables,** at serve time of an approved version. The
    CLI and the SDK leave `{{…}}` as written. No contact detail goes into a repository.
17. **Consent is opt-in everywhere and is given only on a page of consentedge:** the
    middleware's consent page or the privacy portal. An app cannot record consent. Every
    consent has a proof.
18. **A check concerns one party.** There is no hybrid of a person and an organisation, and an
    organisation never consents for a private person.
19. **Nothing is lost in a dead-letter queue.** A Worker that has one consumes it: the message
    is kept in durable storage and offered again by the Worker's scheduled run until core takes
    it. While a consent record waits, the choice it records stays in effect.
20. **Never ask twice for the same policy version, per declaration.** A consent record states
    what was presented. Zones, the ask-again lead and a merge decide through `promptDecision`
    and `mergeConsent` in the schema package, not through checks of their own.
21. **The SDK deletes only where it controls the store.** For every other target the
    declaration's `deletion` rule in `PRIVACY.md` decides (`deletionFor`): a task for the
    privacy contact, or guidance for the user. An erasure completes only through
    `erasureProgress`.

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
- Tests with Vitest, in `test/` beside `src/`. Import `test`, `expect` from `vitest`. Browser
  tests with Playwright in `e2e/`; pass `--trace off`.
- Workers: `wrangler.jsonc` is generic; deployment values are variables. `worker-configuration.d.ts`
  is generated by `wrangler types` (run by `typecheck`) and is not committed.
- Errors over HTTP are `application/problem+json`; build them with `problem()` from the schema
  package.
- Commits follow Conventional Commits: `type(scope): summary`, scope is the package.
- Documents and comments: plain English, short sentences, no emojis.
