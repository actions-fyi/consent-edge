# consentedge

A self-hosted, open-source system on Cloudflare Workers that records and enforces data-use
permissions, and derives the legal documents from machine-readable declarations kept next to the
code.

**Status: pre-release, nothing deployed.** The protocol is version 0 (unstable). No package is
published.

## Layout

| Path                  | Package                              | Content                                                                                            |
| --------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `packages/schema`     | `@consentedge/schema`                | The protocol: identifiers, manifest, tiers, events, sync digests, entitlements, tokens, API shapes |
| `workers/core`        | `@consentedge/core` (private)        | The core Worker: API, admin dashboard, user dashboard                                              |
| `packages/sdk`        | `@consentedge/sdk`                   | Integration kit runtime                                                                            |
| `packages/cli`        | `@consentedge/cli`                   | Repo tooling: init, check, build, push                                                             |
| `packages/plugin-api` | `@consentedge/plugin-api`            | Extension interfaces                                                                               |
| `packages/flow`       | `@consentedge/flow`                  | Prototype of the flow framework                                                                    |
| `examples/app`        | `@consentedge/example-app` (private) | A shop integrated with the SDK, and the end-to-end tests of the whole system                       |

Each package has a README for its maintainers. To integrate an app, start with
[examples/app/README.md](examples/app/README.md). `packages/flow` is a prototype; the gate (edge
middleware) is not built.

Packages export their TypeScript source directly, so nothing needs building inside the monorepo.

## Commands

Requires Node 22 and pnpm 10.

```sh
pnpm install
pnpm lint          # oxlint, then the store boundary check
pnpm format        # oxfmt (pnpm format:check to verify only)
pnpm typecheck     # tsgo in every package
pnpm test          # Vitest in every package; the Workers run their tests in workerd
pnpm test:e2e      # end to end: core's dashboards in a browser, then core and the example app together
```

`pnpm test:e2e` starts the Workers under `wrangler dev` and needs the ports 8795 to 8799 and the
Chromium that Playwright installs (`pnpm --filter @consentedge/core exec playwright install chromium`).

## Documentation

[packages/schema/README.md](packages/schema/README.md) describes the protocol as implemented and
lists the choices the implementation had to make. [workers/core/README.md](workers/core/README.md)
covers core, its APIs and its deployment. Agents and contributors: see [AGENTS.md](AGENTS.md).

## Licence

Apache-2.0. See [LICENSE](LICENSE).
