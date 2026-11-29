/**
 * The files `consentedge init` scaffolds. Plain text, so that what lands in the app's repository
 * is easy to read here.
 */
import { DEFAULT_MODULE_PATH } from "../format/schemas.ts";

/** What the templates are filled with. */
export interface TemplateValues {
  /** The app's slug. */
  app: string;
  /** Core's base URL. */
  core: string;
}

/** A file to scaffold: its path relative to the project root, and its content. */
export interface TemplateFile {
  path: string;
  content: string;
}

const SCHEMAS = "node_modules/@consentedge/cli/schemas";

function modeline(depth: number, name: string): string {
  return `# yaml-language-server: $schema=${"../".repeat(depth)}${SCHEMAS}/${name}.schema.json`;
}

/** The scaffold under `privacy/`: settings, one example purpose with its section, empty lists. */
export function privacyTemplates(values: TemplateValues): TemplateFile[] {
  return [
    {
      path: "privacy/consentedge.yaml",
      content: `${modeline(1, "consentedge")}
# Settings of this app for consentedge. Everything under privacy/ is compiled into a manifest by
# "consentedge build" and checked on every pull request by "consentedge check".

# The app's slug, as the deployment's core knows it.
app: ${values.app}

# Base URL of the deployment's core Worker.
core: ${values.core}

# The locales and regions the documents are published in.
locales: [en]
regions: [EU]

# The tier of the change under review: editorial, additive or breaking. Set it in every pull
# request that changes privacy/. The check fails if it is lower than the change requires.
#   editorial  only section text changed
#   additive   a new purpose, feature, recipient, data item or operation (not on a consent purpose)
#   breaking   anything that invalidates existing grants; the purpose's revision must be raised
tier: additive

build:
  # The TypeScript module the app imports and hands to the SDK.
  module: ${DEFAULT_MODULE_PATH}

# Values for {{...}} in the sections. Resolved when the declarations are compiled.
variables:
  controller.name: Example Ltd
`,
    },
    {
      path: "privacy/purposes/example.yaml",
      content: `${modeline(2, "purpose")}
# One file per purpose. The file name is the purpose's name: this one is ${values.app}/example.
# Rename the file, describe what the app really does, and delete what does not apply.

# What kind of data: personal (linkable to a person), confidential (not personal, not public)
# or public.
class: personal

# Whose data: person, organisation or public.
owner: person

# What permits the purpose: consent, contract, legitimate_interest, legal_obligation,
# processor_agreement, confidentiality_terms or source_terms. Changing it is a breaking change.
instrument: consent

# May a subject decline? New optional purposes start switched off.
optional: true

# Raise by one with every breaking change, and only then. Grants are valid for one revision.
revision: 1

# The data items the purpose touches, and what it does with each: collect, store, use, share.
data:
  contact.email: [collect, store, use]

# Third parties the purpose shares data with.
recipients: []

# How long the data is kept, as an ISO 8601 duration. Leave out for no declared limit.
retention: P1Y

# Request paths that serve the purpose. * stands for any run of characters.
routes:
  - /api/example/*

# Cookies the purpose sets.
# cookies: [example_cookie]

# The legal text shown for this purpose, relative to privacy/.
section: sections/example.md
`,
    },
    {
      path: "privacy/sections/example.md",
      content: `## Example

{{controller.name}} uses your email address to do what this example purpose describes. Replace
this text with the wording your privacy contact approves. It is shown to users as it is written
here; any edit changes the section's hash, and a change of meaning needs a higher tier.
`,
    },
    {
      path: "privacy/stores.yaml",
      content: `${modeline(1, "stores")}
# Every place data rests: tables, key-value namespaces, buckets, Durable Objects, caches, logs.
# Each data item names the purposes it is kept for.
stores:
  - id: d1:users
    # The column or key part that links a record to a subject.
    subjectKey: user_id
    items:
      contact.email: [${values.app}/example]
  # A store computed from other stores names its sources:
  # - id: kv:daily-totals
  #   items:
  #     usage.daily_count: [${values.app}/usage-stats]
  #   derivedFrom: [d1:page_views]
`,
    },
    {
      path: "privacy/lowering.yaml",
      content: `${modeline(1, "lowering")}
# Processors whose output carries a weaker label than their input (count, hash, anonymise).
# Every new one is flagged for review.
lowering: []
# - processor: stats.count-users
#   to: aggregate
#   reason: Count only, no identifiers
`,
    },
  ];
}

/** The path of the workflow `init` writes, relative to the project root. */
export const WORKFLOW_PATH = ".github/workflows/consentedge.yml";

/** The GitHub Actions workflow template: check on pull requests, push after a merge. */
export function workflowTemplate(): TemplateFile {
  return {
    path: WORKFLOW_PATH,
    content: `# Checks privacy/ on every pull request and submits it to core after a merge.
# Adapt the install step to your package manager, and pin the actions to commit hashes.
name: consentedge

on:
  pull_request:
    paths: ["privacy/**", "${DEFAULT_MODULE_PATH}"]
  push:
    branches: [main]
    paths: ["privacy/**"]

permissions:
  contents: read

jobs:
  check:
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    permissions:
      contents: read
      # Lets the job request the OIDC token with which it reads the published manifest from core.
      # Core answers it for any ref of a repository the app trusts. A pull request from a fork
      # gets no token: check it with "--base-ref origin/main" instead.
      id-token: write
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      # Fails when the generated module was not rebuilt after a change to privacy/.
      - run: npx consentedge build --check
      # Compares with the manifest core has published. The declared tier is "tier" in
      # privacy/consentedge.yaml. The report lands in the job summary.
      - run: npx consentedge check --summary

  push:
    if: github.event_name == 'push'
    runs-on: ubuntu-latest
    # Core can be configured to accept only this environment.
    # environment: production
    permissions:
      contents: read
      # Lets the job request the OIDC token core authenticates it with. No secret is stored.
      id-token: write
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      # Creates pending policy versions. The privacy contact approves them in the admin dashboard.
      - run: npx consentedge push
`,
  };
}

/** Where GitHub looks for a CODEOWNERS file, relative to the project root. */
export const CODEOWNERS_PATHS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"] as const;

/** The line that makes the privacy contact a required reviewer of `privacy/`. */
export const CODEOWNERS_LINE = "/privacy/ @your-privacy-contact";

/** A CODEOWNERS file with the hint, written only when the repository has none. */
export function codeownersTemplate(): TemplateFile {
  return {
    path: CODEOWNERS_PATHS[0],
    content: `# Changes to the declarations and legal texts need the privacy contact's review.
# Replace the handle, remove the "#", and require code owner review in the branch protection.
# A review here does not approve a policy version: that happens in the admin dashboard.
# ${CODEOWNERS_LINE}
`,
  };
}
