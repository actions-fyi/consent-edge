# consentedge

A self-hosted, open-source system on Cloudflare Workers that records and enforces data-use
permissions, and derives the legal documents from machine-readable declarations kept next to the
code. See [docs/01-scope.md](docs/01-scope.md).

**Status: pre-release, nothing deployed.** The protocol is version 0 (unstable). No package is
published.

## Layout

| Path                  | Package                              | Content                                                                                            |
| --------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `packages/schema`     | `@consentedge/schema`                | The protocol: identifiers, manifest, tiers, events, sync digests, entitlements, tokens, API shapes |
| `workers/core`        | `@consentedge/core` (private)        | The core Worker: API, admin dashboard, user dashboard                                              |
| `packages/sdk`        | `@consentedge/sdk`                   | Integration kit runtime                                                                            |
| `packages/cli`        | `@consentedge/cli`                   | Repo tooling: check, build, push                                                                   |
| `packages/plugin-api` | `@consentedge/plugin-api`            | Extension interfaces                                                                               |
| `packages/flow`       | `@consentedge/flow`                  | Prototype of the flow framework                                                                    |
| `examples/app`        | `@consentedge/example-app` (private) | A demo Worker                                                                                      |
| `docs/`               |                                      | Scope, glossary, protocol, architecture, decisions                                                 |

Only `packages/schema` is implemented. The other packages are skeletons.

Packages export their TypeScript source directly, so nothing needs building inside the monorepo.

## Commands

Requires Node 22 and pnpm 10.

```sh
pnpm install
pnpm lint          # oxlint, then the store boundary check
pnpm format        # oxfmt (pnpm format:check to verify only)
pnpm typecheck     # tsgo in every package
pnpm test          # Vitest in every package; the Workers run their tests in workerd
```

## Documentation

Start with [docs/04-protocol.md](docs/04-protocol.md) and [docs/02-glossary.md](docs/02-glossary.md).
[docs/implementation-notes.md](docs/implementation-notes.md) lists the working assumptions the code
makes; [packages/schema/README.md](packages/schema/README.md) the choices the protocol
implementation had to make. Agents and contributors: see [AGENTS.md](AGENTS.md).

## Licence

Apache-2.0. See [LICENSE](LICENSE).
