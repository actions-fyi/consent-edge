# consentedge

A self-hosted, open-source system on Cloudflare Workers that records and enforces data-use
permissions. An app declares what it does with data in files next to its code. From those
declarations consentedge derives the legal documents, decides which features may run for which
user, and keeps the records that show who agreed to what, and when.

## Status

**Pre-release. Never deployed.** The protocol is version 0 (unstable). No package is published.

| What                                                                                    | State                                        |
| --------------------------------------------------------------------------------------- | -------------------------------------------- |
| Protocol package, core, SDK, CLI, example app                                           | Built. All tests pass locally                |
| The whole system end to end (policy change, consent, withdrawal, requests, core outage) | Passes locally under `wrangler dev`          |
| Deployment to Cloudflare                                                                | Tested as far as `wrangler deploy --dry-run` |
| Gate (edge middleware), detection, most plugin kinds                                    | Not built                                    |
| Flow framework                                                                          | Prototype                                    |

[ARCHITECTURE.md](ARCHITECTURE.md#known-limitations) lists what is missing or not sound yet.

## Two modes

- **Integrated mode: built.** The app embeds the SDK. It keeps its own copy of its users'
  records in its own database and decides locally, so no request of the app waits for core.
- **Gate mode: not built.** Middleware at the edge in front of a site that cannot embed the SDK.
  The protocol leaves room for it; no code exists.

## Repository layout

| Path                  | Package                              | Content                                                             |
| --------------------- | ------------------------------------ | ------------------------------------------------------------------- |
| `packages/schema`     | `@consentedge/schema`                | The protocol as types, Valibot schemas and pure functions           |
| `workers/core`        | `@consentedge/core` (private)        | The core Worker: protocol API, admin and user APIs, both dashboards |
| `packages/sdk`        | `@consentedge/sdk`                   | The runtime an app embeds                                           |
| `packages/cli`        | `@consentedge/cli`                   | `consentedge init`, `check`, `build`, `push`                        |
| `packages/plugin-api` | `@consentedge/plugin-api`            | Extension interfaces                                                |
| `packages/flow`       | `@consentedge/flow`                  | Prototype of a data-flow framework                                  |
| `examples/app`        | `@consentedge/example-app` (private) | A shop integrated with the SDK, and the end-to-end tests            |
| `scripts`             |                                      | The store boundary check                                            |

Packages export their TypeScript source. Nothing needs building inside the monorepo except
core's dashboards, which the scripts that need them build.

## Quick start

Requires Node 22.18 or later and pnpm 10.

```sh
pnpm install
pnpm lint          # oxlint, then the store boundary check
pnpm format:check  # oxfmt; pnpm format writes
pnpm typecheck     # tsgo in every package
pnpm test          # Vitest in every package; the Workers run their tests in workerd
pnpm test:e2e      # the dashboards in a browser, then core and the example app together
```

`pnpm test:e2e` starts Workers under `wrangler dev`. It needs the ports 8795 to 8799 and
Chromium for Playwright:

```sh
pnpm --filter @consentedge/core exec playwright install chromium
```

### Run core locally

Core needs one secret, its signing key. Make one and start the Worker:

```sh
echo "SIGNING_KEY='$(node examples/app/scripts/generate-key.mjs)'" > workers/core/.dev.vars
pnpm --filter @consentedge/core dev          # builds the dashboards, then wrangler dev on :8787
```

`GET http://localhost:8787/` answers `{ name, protocol }`. Local D1, KV, queues, R2 and Durable
Objects are created by Wrangler under `workers/core/.wrangler`. The schema migrates itself on
the first request.

The admin API is closed until an admin sign-in is configured (`ADMIN_JWT_ISSUER`,
`ADMIN_JWT_AUDIENCE`, `ADMIN_JWKS_URL`). There is no built-in local identity provider. The
end-to-end suites start one; see `examples/app/e2e/support/` for a complete local system with
an admin, a CI issuer and a registered app.

### Run the example app locally

```sh
cd examples/app
echo "APP_SIGNING_KEY='$(node scripts/generate-key.mjs)'" > .dev.vars
pnpm dev --port 8788 --var CORE_URL:http://localhost:8787 --var PUBLIC_URL:http://localhost:8788
```

The app answers without core. Until it has synced with a core where it is registered and has a
published manifest, every purpose is off (`purpose_unknown`). [examples/app/README.md](examples/app/README.md)
walks through the integration.

## Configuring a deployment

Nothing here has been run against Cloudflare yet. This is what the deploy step expects.

1. **Create the D1 database yourself, with a jurisdiction.** A database Wrangler creates on its
   own has none, so the deploy step refuses to run without an ID:

   ```sh
   wrangler d1 create consentedge --jurisdiction=eu
   ```

2. **Set build variables** and deploy. `workers/core/wrangler.jsonc` stays generic; the deploy
   step writes the configuration of your deployment from `CONSENTEDGE_*` variables.

   | Build variable                 | Meaning                                                           |
   | ------------------------------ | ----------------------------------------------------------------- |
   | `CONSENTEDGE_D1_DATABASE_ID`   | Required. The ID of the database from step 1                      |
   | `CONSENTEDGE_D1_DATABASE_NAME` | Default `consentedge`                                             |
   | `CONSENTEDGE_KV_NAMESPACE_ID`  | Default: Wrangler provisions the namespace                        |
   | `CONSENTEDGE_R2_BUCKET`        | Default `consentedge-archive`                                     |
   | `CONSENTEDGE_QUEUE`            | Default `consentedge-webhooks`; the dead-letter queue adds `-dlq` |
   | `CONSENTEDGE_WORKER_NAME`      | Default `consentedge-core`                                        |
   | `CONSENTEDGE_ROUTES`           | Custom domains, comma-separated                                   |
   | `CONSENTEDGE_PLUGINS`          | Plugin modules to build in                                        |
   | `CONSENTEDGE_VAR_<NAME>`       | Sets the Worker variable `<NAME>`                                 |

   ```sh
   CONSENTEDGE_D1_DATABASE_ID=… pnpm --filter @consentedge/core run deploy
   ```

   `--print` shows the resulting configuration; `--dry-run` bundles without uploading.

3. **Set the secret** `SIGNING_KEY`: core's Ed25519 private key as a JWK
   (`wrangler secret put SIGNING_KEY`). It is the only secret. Authentication is asymmetric
   everywhere.

4. **Set Worker variables.** Core has a default for each; these matter for a real deployment:

   | Variable                                                   | Meaning                                                                                           |
   | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
   | `CORE_ORIGIN`                                              | Core's public origin. Needed for webhooks sent by scheduled work                                  |
   | `ADMIN_JWT_ISSUER`, `ADMIN_JWT_AUDIENCE`, `ADMIN_JWKS_URL` | The admin sign-in (Cloudflare Access or OpenID Connect). All three, or the admin API stays closed |
   | `ADMIN_HOSTNAME`                                           | If set, the admin API and dashboard answer on this hostname only                                  |
   | `SKEW_WINDOW_SECONDS`                                      | Default 300                                                                                       |
   | `ARCHIVE_AFTER_DAYS`                                       | Copies older log entries to R2. Default off                                                       |

   The full list is in [workers/core/README.md](workers/core/README.md#configuration).

5. **Create the queues** (`consentedge-webhooks` and `consentedge-webhooks-dlq`) once.

6. **Open the admin dashboard** at `/admin/`, name the privacy contact, set locales, regions
   and the template variables (`controller.name`, …), and register each app with its key set
   URL, its base URL and the repository whose CI may submit its manifests.

There is no database deploy step: core migrates its own schema at runtime.

## Documentation

| Document                                         | Content                                                                                                 |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| [ARCHITECTURE.md](ARCHITECTURE.md)               | Components, storage, the main flows, availability, authentication, security, testing, known limitations |
| [PROTOCOL.md](PROTOCOL.md)                       | The protocol, version 0, as implemented                                                                 |
| [CONTRIBUTING.md](CONTRIBUTING.md)               | Setup, conventions, and how to change the schema, an endpoint or the protocol                           |
| [SECURITY.md](SECURITY.md)                       | Reporting a vulnerability; the security model in brief                                                  |
| [AGENTS.md](AGENTS.md)                           | The short rule sheet for coding agents                                                                  |
| [examples/app/README.md](examples/app/README.md) | Integrating an app, step by step                                                                        |
| Package READMEs                                  | Each package's guide for its maintainers                                                                |

## Not legal advice

consentedge is software, not legal advice. No lawyer has reviewed it, its defaults or the texts
in its examples. Deployers are responsible for their own legal texts and for how they use the
system.

## Licence

Apache-2.0. See [LICENSE](LICENSE).
