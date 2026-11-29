# @consentedge/cli

Repo tooling of the integration kit: the `consentedge` command with `init`, `check`, `build` and
`push`. It reads the declarations an app keeps under `privacy/`, compiles them into the protocol's
manifest, judges the tier of a change on every pull request, generates the module the SDK reads,
and submits the manifest to core after a merge.

Protocol types, hashing, tier rules and request bodies come from `@consentedge/schema`. This
package defines only what the protocol leaves open: the files under `privacy/`.

```sh
consentedge init --app example --core https://consent.example.com
consentedge build            # privacy/.generated/manifest.json + src/consentedge.generated.ts
consentedge check            # compares with the manifest core has published
consentedge push             # in CI, after the merge
```

Node 22.18 or later. Inside the monorepo the command runs the TypeScript source directly
(`node packages/cli/bin/consentedge.js`); there is no bundler.

## The files under `privacy/`

```
privacy/
  consentedge.yaml        settings of the app
  purposes/<name>.yaml    one declaration per purpose; the ID is <app>/<name>
  sections/<name>.md      the legal text of a purpose
  stores.yaml             every place data rests
  lowering.yaml           lowering processors
  features.yaml           optional: app capabilities and the purposes each needs
  .generated/             build output (ignored by git by default)
```

`fixtures/sample-app/privacy/` is a complete example; the tests and the example app use it.

Every YAML file is validated against a Valibot schema in `src/format/schemas.ts`, built from the
manifest schemas of `@consentedge/schema`. Unknown members are errors. YAML 1.2: `yes` is a
string, duplicate keys are errors, merge keys are off. JSON Schemas for editors are published in
`schemas/`; `init` writes a `# yaml-language-server: $schema=…` line into each file that points
at `node_modules/@consentedge/cli/schemas/`.

### `consentedge.yaml`

```yaml
app: example # the app's slug
core: https://consent.example.com # base URL of core
locales: [en, de]
regions: [EU]
tier: additive # the tier declared for the change under review
build:
  module: src/consentedge.generated.ts # default
variables: # values for {{...}} in sections
  controller.name: Example GmbH
```

`app`, `core`, `locales` and `regions` are required. `tier` is the author's declaration for the
current pull request (protocol §4); `--tier` overrides it.

### `purposes/<name>.yaml`

```yaml
class: confidential # personal | confidential | public
owner: organisation # person | organisation | public
instrument: confidentiality_terms
optional: true
revision: 2
data: # data item: operations (collect, store, use, share)
  repo.commit_titles: [use, share]
  repo.summary: [store]
recipients: [anthropic] # default: none
retention: P90D # optional; without it there is no declared limit
routes: ["/api/summaries/*"] # optional
cookies: [] # optional
section: sections/ai-summaries.md # optional; relative to privacy/
```

The purpose ID is `<app>/<file name>`. A catalogue purpose writes `id: cat/<vendor>/<name>`; any
other `id` must equal the ID the file name gives. `section` is a path, or
`{ path, locale?, regions? }` for a variant; the hash is computed and never written.

### `stores.yaml`, `lowering.yaml`, `features.yaml`

The same members as in the manifest, under one top-level key:

```yaml
stores:
  - id: d1:summaries
    subjectKey: installation_id
    items:
      repo.summary: [example/ai-summaries]
    derivedFrom: [github:commits]
```

```yaml
lowering:
  - processor: stats.count-users
    to: aggregate
    reason: Count only, no identifiers
```

```yaml
features:
  - id: summaries
    purposes: [example/ai-summaries]
```

`stores.yaml` and `lowering.yaml` must exist (write an empty list); `features.yaml` may be absent.

### Sections

Markdown files under `privacy/sections/`. `{{name}}` is replaced by the value of `name` under
`variables` when the declarations are compiled; a variable without a value is an error. The text
is then normalised and hashed as the protocol says (`hashSection`).

## Commands

Every command takes `--root <dir>` (the directory that holds `privacy/`; default: the working
directory). `consentedge --help` prints all options.

### `init`

Writes the scaffold: `privacy/` with a commented example purpose and section,
`.github/workflows/consentedge.yml` (check on pull requests; push on `main`; both jobs with
`id-token: write`, because core answers only CI it trusts), and `.github/CODEOWNERS` with a commented line for `privacy/` if the
repository has no CODEOWNERS file. Existing files are kept unless `--force` is given. An existing
CODEOWNERS file is never changed; the line to add is printed.

### `check`

1. Compiles the declarations and validates the manifest (`validateManifest`).
2. Gets the base of the change: from core (`GET /v1/apps/:app/manifests/base`: the manifest
   core will compare the submission with, which is the published one unless a change is
   approved and waits for its effective date; core wants a token, see "Authentication" below),
   from `--base <file>` (a manifest, or that endpoint's answer), from `--base-ref <ref>`
   (compiles `privacy/` at that git ref), or none with `--no-base`.
3. Computes the minimum tier (`computeMinimumTier`) and compares it with the declared tier. With
   core as the base, the highest revision every purpose ever had is known too: a purpose that
   was removed and is declared again is breaking and must start above it. A file or a git ref
   does not know that history; core checks it again at `push`.

The check fails when no tier is declared, when the declared tier is below the minimum, or when a
revision rule is violated (a breaking change without a raised revision; a revision raised without
a breaking change; a decreased revision). New or retargeted lowering processors are listed under
"Review needed" and do not fail it. A declared tier above the minimum passes with a note.

Output: text; `--json` prints the report (`CheckReport` in `src/check/evaluate.ts`); `--summary`
appends GitHub-flavoured Markdown to `$GITHUB_STEP_SUMMARY`, or prints it when that is not set.

### `build`

Writes `privacy/.generated/manifest.json` and the TypeScript module (`--module`, else
`build.module`, else `src/consentedge.generated.ts`):

```ts
import type { Hash, Manifest } from "@consentedge/schema";
const generated: { manifest: Manifest; sections: Record<Hash, string> } = …;
export default generated;
```

`sections` holds the normalised text of every section the manifest references, by hash. This
shape is the contract with `@consentedge/sdk` (`Generated`); change both together.

The output depends only on the declarations and on `--commit`, never on the clock, the working
directory or the environment, so the module can be checked in and diffed. `build --check` writes
nothing and fails when the module is missing or differs; `manifest.json` is compared only if it
exists. The data in the module is marked `// prettier-ignore`, which Prettier and oxfmt honour, so
formatters leave it byte-stable.

### `push`

Compiles, then sends `{ manifest, sections, tier, effectiveAt? }` (`ManifestSubmitRequestSchema`)
to `POST /v1/apps/:app/manifests` and prints the pending policy versions core created. `--dry-run`
prints the body and sends nothing.

The bearer token is `--token`, else `CONSENTEDGE_TOKEN`, else a GitHub Actions OIDC token
requested from `ACTIONS_ID_TOKEN_REQUEST_URL` with core's URL as audience (`--audience`
overrides). No secret is stored anywhere. Tokens are never printed.

### Authentication

Core answers both calls only to CI it trusts for the app (the app's trust rules: repository, ref
and optionally environment), with the token as `Authorization: Bearer`:

| Call                         | Core accepts                                                      |
| ---------------------------- | ----------------------------------------------------------------- |
| `check` (published manifest) | a CI token from a trusted repository, on any ref; or an app token |
| `push` (submit the manifest) | a CI token that matches a trust rule in full                      |

So the pull request job needs `permissions: id-token: write` too, and a pull request from a fork,
which gets no token, is checked with `--base-ref origin/main`. A token core does not accept gives
exit code 4. `test/` covers the CLI against local stand-ins; the run against the real core Worker
is the end-to-end suite in `examples/app/e2e`.

### Exit codes

| Code | Meaning                                                                                         |
| ---- | ----------------------------------------------------------------------------------------------- |
| 0    | Success                                                                                         |
| 1    | Check failed: tier missing or too low, revision rule violated, or (`build --check`) stale files |
| 2    | Wrong usage                                                                                     |
| 3    | Invalid declarations. Messages are `file:line:column: error: message [code]`                    |
| 4    | Core, the token endpoint, the base manifest or the git ref is unavailable or refused            |

## As a library

```ts
import { compileDeclarations, fileSystemReader } from "@consentedge/cli";

const result = await compileDeclarations({ reader: fileSystemReader(root), commit });
if (result.ok) (result.manifest, result.hash, result.sections, result.config, result.warnings);
else result.errors; // Diagnostic[]: severity, code, file, line, column, message
```

`compileDeclarations` never throws for invalid declarations. A `SourceReader` lists and reads the
files of one `privacy/` directory: `fileSystemReader(root)`, `memoryReader(files)`, or
`(await gitRefSource(root, ref)).reader`. Also exported: `run(argv, io)` (the whole CLI in
process, returning the exit code), `check`, `evaluateCheck`, the renderers, the file schemas, and
the two calls to core (`fetchBaseManifest`, `submitManifest`).

## Source layout

| Path                                     | Concern                                                             |
| ---------------------------------------- | ------------------------------------------------------------------- |
| `bin/consentedge.js`, `src/main.ts`      | Entry point                                                         |
| `src/cli.ts`                             | Arguments, dispatch, usage text, errors to exit codes               |
| `src/commands/*.ts`                      | One file per command; `project.ts` holds what they share            |
| `src/format/schemas.ts`                  | The declaration format as Valibot schemas                           |
| `src/format/yaml.ts`                     | YAML parsing, validation, issue-to-line mapping                     |
| `src/compile/load.ts`                    | Reads and validates every file                                      |
| `src/compile/sections.ts`, `template.ts` | Variables, normalisation, hashing of sections                       |
| `src/compile/compile.ts`                 | Assembles and validates the manifest; maps manifest issues to files |
| `src/source/reader.ts`, `git.ts`         | File access: working tree, memory, git ref                          |
| `src/check/base.ts`, `evaluate.ts`       | The base manifest; the verdict                                      |
| `src/report/*.ts`                        | Text and Markdown reports                                           |
| `src/generate/render.ts`                 | `manifest.json` and the TypeScript module                           |
| `src/remote/core.ts`, `oidc.ts`          | The two calls to core; the token                                    |
| `src/init/templates.ts`                  | What `init` writes                                                  |
| `scripts/generate-schemas.ts`            | Writes `schemas/*.schema.json`                                      |
| `fixtures/sample-app/`                   | A complete app: declarations and the module built from them         |

## Maintenance

- How the declaration format is versioned, and what a change to it must keep stable, is in
  [CONTRIBUTING.md](../../CONTRIBUTING.md), "Change the declaration format".
- After changing `src/format/schemas.ts`: `pnpm --filter @consentedge/cli schemas`, then
  `pnpm format`. A test fails while `schemas/` is stale.
- After changing the sample app's declarations or the module renderer: run
  `node ../../bin/consentedge.js build` in `fixtures/sample-app`. A test fails while its module
  is stale.
- Tests run every command in process through `run(argv, io)` against copies of the sample app in
  temporary directories, real git repositories, and local HTTP servers that validate bodies with
  the schema package. Nothing is mocked.
- `pnpm --filter @consentedge/cli build` compiles to `dist/`, which `bin/consentedge.js` prefers
  when present. Publishing is not solved: `@consentedge/schema` exports TypeScript source, and
  Node does not strip types under `node_modules`. The schema package needs a build, or the CLI a
  bundle, before either is published.

## Choices

The protocol says declarations and sections live under `privacy/` and that the CLI compiles them.
Everything below is this package's choice and can change while the protocol is at version 0.

1. **File format.** YAML, one file per purpose, lists for stores, lowering processors and
   features, with the manifest's member names. Purpose IDs come from file names, so two files
   cannot declare the same purpose. Store items and features name purposes by full ID.
2. **Required files.** `stores.yaml` and `lowering.yaml` must exist, so that deleting one is a
   visible error and not a silent removal of declarations.
3. **Stable order.** Purposes, stores, features and lowering processors are sorted by ID; data
   items by name; operations in the order `collect`, `store`, `use`, `share`; all other lists
   alphabetically. Reordering a file therefore never changes the manifest's hash.
4. **Empty optional lists.** Empty `routes`, `cookies` and `features` are left out of the
   manifest; `recipients` defaults to an empty list. Otherwise `routes: []` and no `routes` would
   hash differently and count as a change.
5. **Template variables** are resolved by the CLI at compile time from `variables` in
   `consentedge.yaml`, because the submit request carries text "already resolved" and the SDK
   serves the compiled text. Values are inserted as written and not scanned again. There is no
   escape for a literal `{{name}}`.
6. **Sections** must be `.md` files under `privacy/sections/`, without `.` or `..` segments, are
   at most 200 000 characters (the request's limit) and not empty. A section file no purpose
   names is a warning.
7. **`locales` and `regions`** only validate: a section's `locale` and `regions` must be listed,
   by exact match (`DE` is not covered by `EU`). They are not part of the manifest.
8. **The commit.** `check` and `push` stamp the manifest with `--commit`, else `GITHUB_SHA`, else
   `HEAD`; `check` outside a git repository uses the placeholder. `build` uses `--commit`, else
   the placeholder `0000000`: a file that is checked in cannot name the commit that contains it.
   So the checked-in module's manifest differs from the pushed one in `commit` (and in hash).
   The SDK's `manifestIsCompiled` status compares the declarations without the commit, so it is
   true for a checked-in module once core has published the same declarations.
9. **Declared tier.** In `consentedge.yaml` (`tier`), overridden by `--tier`. It is not reset
   after a merge; the author sets it in each pull request that changes `privacy/`. No declared
   tier fails `check` and is a usage error for `push`.
10. **Review of lowering processors** is reported, not enforced: the check passes.
11. **`--base-ref`** compiles the ref's own `privacy/`, with that ref's variables and its commit.
    A ref without `privacy/consentedge.yaml` counts as "nothing published". The result is what
    was declared at the ref, which is not necessarily what core has published.
12. **The published manifest endpoint** is called without a token unless one is given or the job
    can request an OIDC token. Core does protect it (see "Authentication"), so a check without
    a token ends with exit code 4 and the advice to use `--base-ref` or `--base`.
13. **OIDC audience:** the `core` URL without trailing slashes. Core expects its own origin
    unless the deployment sets `CI_OIDC_AUDIENCE`; for a `core` URL with a path, pass
    `--audience` or set that variable.
14. **Exit codes** as listed above.
15. **`privacy/.generated/`** gets a `.gitignore` containing `*` the first time `build` runs.
    Remove its content to check the manifest in.
16. **The module's type check.** The manifest literal is written
    `({…} satisfies ManifestInput) as unknown as Manifest`: the literal is checked against the
    manifest's shape, and the cast only adds the brand of the hashes.
