# consentedge

A self-hosted, open-source consent system on Cloudflare Workers. It puts a middleware in front
of a site. The middleware shows the privacy policy, asks each visitor for consent, and lets
through only what the visitor agreed to: requests, cookies, storage keys, scripts and outbound
hosts. A backend keeps every version of the policy and the records that show who agreed to
what, and when.

## How it works

The unit of consent is a **declaration**: one block of the privacy policy that says what data
is used, for what, for how long, by which hosts, scripts and cookies. A declaration is either
required or optional. An optional one is off until the visitor allows it. Consent is opt-in
everywhere.

A declaration can name **zones**: the paths of the site on which it is active, such as an
account area. The visitor is asked for it on entering the zone, not before. A required
declaration can have zones too: it is then required for that part of the site only.

```mermaid
flowchart LR
  browser["Browser"] --> gate["Middleware (workers/gate)"]
  gate --> app["App or site"]
  gate -- "policy seen, consents, findings" --> core["Core (workers/core)"]
  app -. "its copy of the records, in the background" .- core
  contact["Privacy contact"] -- "approves each policy version" --> core
  repo["App repository: PRIVACY.md, CLI check in CI"] -. "deployed as" .-> app
```

### Who owns the policy

- **An app with the SDK owns its policy.** The policy is a `PRIVACY.md` in the app's repository.
  Each declaration is an HTML comment in that file, followed by the text the visitor reads. The
  app serves the file. Nothing connects the repository to the backend: there is no push from
  CI and no token.
- **A site without the SDK** has its policy written in the admin dashboard, in the same format.
- **consentedge keeps every content it has seen**, as a numbered version, and never discards
  one. A new version waits until the **privacy contact** (the person the deployment names to
  decide) approves it. Until then the previous version stays in force and the site keeps
  working.
- **Only consentedge fills template variables** such as `{{controller.name}}`. The privacy
  contact gives the values with the approval. No contact detail is in a repository, and an app
  does not redeploy because a contact changes.

### The middleware (`workers/gate`)

A Worker on the site's routes, in the deployer's own Cloudflare account. It serves the consent.
Without it no visitor can consent.

- **Before it forwards a request** it looks the route up in the app's route map and checks the
  visitor's consent for the declarations that route can reach. Without consent an API request
  gets an error and a page navigation gets the consent page.
- **It asks per declaration, and once per policy version.** On entering a zone the consent page
  shows only the declarations of that zone the visitor has not answered. A required one is
  shown without a box. The record says what was presented, so nothing is shown twice.
- **After the app answers** it does not trust the answer. The app states in a response header
  which declarations it actually processed. The middleware compares that with the route map
  and reports a mismatch. It removes cookies and script tags that no consented declaration
  lists, and sends a Content-Security-Policy computed from the visitor's consent.
- **The consent page** shows the policy with every optional box unselected. The buttons stand
  at the end: "Allow all" and "Only required", equally prominent, and "Allow selected". The
  page records the interaction (pointer, touch, scroll, key presses, and where the press
  landed) as the **proof of consent**. No IP address and no user agent is recorded anywhere.
- **Anonymous visitors** get a random ID in a first-party cookie, and only when they make a
  choice. The cookie carries the signed consent state, so no page view waits for the backend.
- **Withdrawal** takes effect at once and expires the cookies and storage keys the declaration
  covers.
- **Two periods.** A consent lasts for the site's validity (twelve months unless set). From the
  ask-again lead before its end (90 days unless set) the visitor is asked again, and the old
  consent keeps counting until the answer or the end. The visitor cookie lasts as long as the
  consent in it.
- **Signing in merges.** What a visitor allowed is carried into the account, together with the
  fact that the visitor answered that policy version. What was declined stays declined, and
  the account is not asked again.
- **Nothing is lost when core is away.** A record core does not take is retried, then held in
  durable storage and offered again by the scheduled run. The choice stays in effect
  meanwhile. Core and the SDK do the same with what they cannot deliver.

### Core (`workers/core`)

One Worker per deployment. It holds the policy versions, the consent records in a hash-chained
log, the proofs of consent, the middleware's findings, the export and erasure requests, and
the deletion tasks. It serves two dashboards:

- the **admin dashboard**: approve policy versions, write policies for sites without the SDK,
  set a site's two periods, see findings and drift, inspect records and proofs, follow
  requests, mark deletion tasks done, see how many records wait for delivery, verify the log;
- the **privacy portal** for users: their choices, withdrawal, the policy versions, requests,
  and what is left for them to delete themselves.

### The SDK (`packages/sdk`)

The runtime an app embeds. It does not decide whether a request is served: that is the
middleware's job.

- Inputs enter through the SDK and are **labelled** with their declaration. The label travels
  in the TypeScript type and at run time, through every step to the outputs.
- Code is tied to a declaration in code: `declaration("analytics")` as a decorator or a
  wrapper. Such code runs only for a party that consented.
- The app can ask up front whether a user consented, to leave a feature out.
- The SDK deletes labelled data on withdrawal, erasure and when a retention runs out.
- It keeps a **holding** for all labelled data it stores or sends out: whose it is, which
  declaration, where it went, and a reference to find it again. Never the value. Where the SDK
  cannot delete, `PRIVACY.md` says who does: the privacy contact, who gets a **deletion task**
  in the admin dashboard, or the user, who is shown guidance. An erasure request is complete
  only when its tasks are done.
- It keeps the app's copy of its users' records in the app's own database and syncs with core
  in the background. No request of the app waits for core.

### The analyzer and the CLI (`packages/analyzer`, `packages/cli`)

Static analysis for the app's repository. It talks to no server.

- The analyzer builds **one graph of all data paths** of the app: inputs, steps, outputs, with
  their labels.
- `consentedge update` stores the graph in a lock file, writes the route map and the module
  the SDK reads, and raises a declaration's revision on a breaking change.
- `consentedge check` runs in CI. Change detection is the structural difference between the
  stored graph and the current one. A difference that no change of the declarations matches is
  **drift**, and the check fails.

## Status

**Pre-release. Nothing is deployed.** The protocol is version 0 (unstable). No package is
published.

| What                                                                                    | State                                               |
| --------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Protocol package, core with both dashboards, middleware, SDK, analyzer, CLI, example    | Built, with tests                                   |
| The whole system in a browser: example app behind the real middleware and the real core | Runs locally under `wrangler dev` (`pnpm test:e2e`) |
| Deployment to Cloudflare                                                                | Never done. Core's deploy step has a dry run only   |

Not built yet:

- **The cookie scan**: a crawler that finds a site's cookies from the dashboard.
- **Detection for sites without the SDK.** For such a site the middleware enforces cookies,
  scripts and hosts from the policy written in the dashboard. It validates no route and knows
  no signed-in user.
- **Translation.** A policy has one language. Localisation is what exists: a declaration can be
  limited to jurisdictions, and text can depend on where the visitor is.
- **The declaration catalogue**: a shared collection that maps known scripts, hosts and cookies
  to declaration templates. Findings already carry what such a lookup will need.
- **IAB TCF.**

[ARCHITECTURE.md](ARCHITECTURE.md#known-limitations) lists what else is missing or not sound.

## Repository layout

| Path                  | Package                              | Content                                                                |
| --------------------- | ------------------------------------ | ---------------------------------------------------------------------- |
| `packages/schema`     | `@consentedge/schema`                | The protocol as types, Valibot schemas and pure functions              |
| `workers/core`        | `@consentedge/core` (private)        | The core Worker: protocol API, admin and user APIs, both dashboards    |
| `workers/gate`        | `@consentedge/gate` (private)        | The middleware Worker: consent page, enforcement, reports to core      |
| `packages/sdk`        | `@consentedge/sdk`                   | The runtime an app embeds: labels, declaration code, local records     |
| `packages/analyzer`   | `@consentedge/analyzer`              | Builds the data-path graph of a TypeScript app                         |
| `packages/cli`        | `@consentedge/cli`                   | `consentedge init`, `check`, `update`                                  |
| `packages/plugin-api` | `@consentedge/plugin-api`            | Extension interfaces for core                                          |
| `examples/app`        | `@consentedge/example-app` (private) | A shop integrated with the SDK, and the end-to-end tests of the system |
| `scripts`             |                                      | The store boundary check that `pnpm lint` runs                         |

Packages export their TypeScript source. Nothing needs building inside the monorepo except
core's dashboards and the middleware's page scripts; the scripts that need them build or check
them.

## Quick start

Requires Node 22.18 or later and pnpm 10.

```sh
pnpm install
pnpm lint          # oxlint, then the store boundary check
pnpm format:check  # oxfmt; pnpm format writes
pnpm typecheck     # tsgo in every package
pnpm test          # Vitest in every package; the Workers run their tests in workerd
```

### Look at the example app

[`examples/app`](examples/app/README.md) is a small shop. Its
[`PRIVACY.md`](examples/app/PRIVACY.md) is the policy. Start there.

```sh
cd examples/app
pnpm privacy:check   # consentedge check: do the code's data paths and PRIVACY.md agree?
pnpm test            # the same check, then the Worker alone in workerd
```

Change a declaration or a route, run `pnpm privacy:check` again, and see what it reports.
`pnpm privacy:update` writes the generated files.

### Run the whole system locally

```sh
pnpm --filter @consentedge/core build   # the dashboards, once
cd examples/app
node e2e/server.ts
```

This starts core, the middleware and the shop, each under `wrangler dev` with fresh keys and
empty local storage. It needs the ports 8795 to 8799 and 9797 to 9799.

| Where                    | What                                             |
| ------------------------ | ------------------------------------------------ |
| `http://localhost:8797/` | The site: the shop behind the middleware         |
| `http://localhost:8798/` | The shop alone                                   |
| `http://localhost:8795/` | Core; the admin dashboard is at `/admin/`        |
| `http://localhost:8796/` | A stand-in for the admin sign-in, for tests only |

Core itself listens on 8799. Port 8795 forwards to it, so that a test can cut the line to core.
The server also calls the scheduled run of each Worker every few seconds: `wrangler dev` fires
no cron trigger.

A fresh core knows no site and no privacy contact, so nobody is asked for consent yet. The
steps a deployer takes are in [`examples/app/e2e/support/core.ts`](examples/app/e2e/support/core.ts):
name the privacy contact, register the site, approve the first policy version. The end-to-end
tests do exactly that, and then act as a visitor in a browser:

```sh
pnpm test:e2e   # in examples/app: the whole system in Chromium, a few minutes
```

From the repository root `pnpm test:e2e` runs three suites, one after another: core's
dashboards, the middleware, and the example app behind both. They need the ports 8785 to 8787
and 8795 to 8799, and Chromium for Playwright:

```sh
pnpm --filter @consentedge/core exec playwright install chromium
```

## Deploying

Nothing here has been run against Cloudflare. The order a deployment follows:

1. **Core.** Create the D1 database yourself, with a jurisdiction
   (`wrangler d1 create consentedge --jurisdiction=eu`). Deploy with
   `CONSENTEDGE_D1_DATABASE_ID=… pnpm --filter @consentedge/core run deploy`. Set the secret
   `SIGNING_KEY` and the admin sign-in variables. Core migrates its own database at run time.
   See [workers/core/README.md](workers/core/README.md#deployment).
2. **Setup.** Open `/admin/`, name the privacy contact, and give the template variable values.
3. **The app.** Give it a signing key, `CORE_URL` and `SITE_ORIGIN`, and deploy it. Register it
   in the admin dashboard with its key set URL, the base URL of its endpoints and the site's
   origin. See [examples/app/README.md](examples/app/README.md).
4. **The middleware.** Deploy `workers/gate` on the site's routes with `APP`, `CORE_URL` and its
   own `SIGNING_KEY`. See [workers/gate/README.md](workers/gate/README.md#configuration).
5. **First policy version.** Open the site once. The middleware hands the app's `PRIVACY.md` to
   core. The privacy contact approves it. From then on visitors are asked.

Every signing key is an Ed25519 private key as a JWK. There are no shared secrets: each party
signs with its own key and publishes the public half.

## Documentation

| Document                                         | Content                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------- |
| [ARCHITECTURE.md](ARCHITECTURE.md)               | Components, storage, the main flows, trust and keys, testing, known limitations |
| [PROTOCOL.md](PROTOCOL.md)                       | The protocol, version 0: formats, records, tokens, endpoints, the middleware    |
| [CONTRIBUTING.md](CONTRIBUTING.md)               | Setup, conventions, and the workflows for common changes                        |
| [SECURITY.md](SECURITY.md)                       | Reporting a vulnerability; the security model in brief                          |
| [AGENTS.md](AGENTS.md)                           | The short rule sheet for coding agents                                          |
| [examples/app/README.md](examples/app/README.md) | Integrating an app, step by step                                                |
| Package READMEs                                  | Each package's guide for its maintainers                                        |

## Not legal advice

consentedge is software, not legal advice. No lawyer has reviewed it, its defaults or the texts
in its examples. Deployers are responsible for their own legal texts and for how they use the
system.

## Licence

Apache-2.0. See [LICENSE](LICENSE). The lists of countries and regions, the Global Privacy
Control mapping and the review data of the regional rules are derived from c15t; see
[NOTICE](NOTICE).
