/**
 * The files `consentedge init` scaffolds. Plain text, so that what lands in the app's repository
 * is easy to read here.
 */
import { PRIVACY_FILE_NAME } from "../inspect.ts";

/** A file to scaffold: its path relative to the project root, and its content. */
export interface TemplateFile {
  path: string;
  content: string;
}

/**
 * A `PRIVACY.md` with one required declaration and an optional one, each with its attributes
 * explained in `#` lines, which the format ignores (protocol §3).
 */
export function privacyTemplate(app: string): TemplateFile {
  return {
    path: PRIVACY_FILE_NAME,
    content: `<!-- consentedge:policy
# This file is the app's privacy policy. The app serves it; consentedge reads it from there.
# Everything consentedge reads is in comments like this one. Lines starting with # are ignored.
app: ${app}
locale: en
# An added category: its ID, the base category it behaves like (necessary, functionality,
# experience, measurement, marketing) and the label it is shown under.
category: performance = measurement "Performance"
-->

# Privacy policy

Replace this text with your policy. Variables such as {{contact.name}} are filled by consentedge
from the deployment's settings when an approved version is served. Never fill them in here.

<!-- consentedge:declaration
# A declaration is the unit of consent. This one is required: it needs no consent.
id: account
# Raised by "consentedge update" when a change is breaking. Do not raise it by hand.
revision: 1
optional: false
# Whose data: person, organisation or public.
owner: person
# One line per data item: what is done with it (collect, store, use, share).
data: account.email = collect, store, use
# How long the data is kept, as an ISO 8601 duration.
retention: P2Y
# The cookies this declaration covers, as name patterns.
cookies: session
-->

## Your account

We keep your email address to sign you in.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
# An optional declaration: code tied to it runs only for people who consented.
# In code: declaration("performance-tracking")(fn), or @declaration("performance-tracking").
id: performance-tracking
revision: 1
optional: true
owner: person
category: performance
# Where it applies. Leave out for everywhere.
# jurisdiction: EU, US-CA
# The declarations whose data it also uses.
depends-on: account
data: usage.page_views = collect, use
# Who receives the data, the hosts the app sends it to, the scripts it loads.
# recipients: example-analytics
# hosts: *.analytics.example
# scripts: cdn.analytics.example/tag/*.js
retention: P90D
cookies: _perf_*
# storage: perf.*
# Zones: the paths of the site on which the declaration is active. Leave out for the whole
# site. Visitors are asked when they enter a zone. A required declaration can have zones too:
# it is then required for that part of the site only, and shown to a visitor who enters it.
# Code tied to a declaration may only run on routes inside its zones ("consentedge check" fails
# otherwise), and the zones must lie inside the zones of every declaration it depends on.
# zones: /shop/*, /blog/*
# Deletion: how the data is deleted where the SDK cannot delete it itself. One line per host
# (it must be among "hosts") or per store the app writes to. "manual" is a step for the privacy
# contact: the text is the instruction, and consentedge lists a task for each case. "user" is
# for the user to do: the text guides them, and a link may follow. Stores the SDK controls are
# deleted by the SDK and need no line. The text is one line in double quotes; no variables.
# deletion: host *.analytics.example = user "Sign in and delete your profile." https://privacy.analytics.example/delete
# deletion: store queue:EXPORTS = manual "Purge the exports of this person from the archive."
-->

## Performance measurement

We measure which pages are used.

<!-- /consentedge:declaration -->
`,
  };
}

/** Where the workflow goes, relative to the project root. */
export const WORKFLOW_PATH = ".github/workflows/consentedge.yml";

/**
 * The GitHub Actions workflow: the check on every pull request. It needs no token and reaches
 * nothing outside the repository.
 */
export function workflowTemplate(): TemplateFile {
  return {
    path: WORKFLOW_PATH,
    content: `# Checks on every pull request that the code's data paths and PRIVACY.md agree.
# Adapt the install step to your package manager, and pin the actions to commit hashes.
name: consentedge

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      # Fails on drift, on a revision that must be raised, and on a stale lock file, route map or
      # build module. The report lands in the job summary. Repair with "npx consentedge update".
      - run: npx consentedge check --summary
`,
  };
}
