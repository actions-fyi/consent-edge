# The dashboards

Two single-page apps, built with Svelte 5 (runes) and bits-ui by Vite and served by core as
static files:

| Dashboard | Served at | Talks to     | Signs in with                                                               |
| --------- | --------- | ------------ | --------------------------------------------------------------------------- |
| Admin     | `/admin/` | `/admin/api` | Cloudflare Access (header on every request), or an ID token in `#id_token=` |
| User      | `/user/`  | `/user/api`  | The app's identity token in `#token=`, exchanged for a session              |

Neither holds data, sets a cookie or writes to browser storage. Tokens that arrive in the URL
fragment are removed from the address bar at once and kept in memory. The chosen language lives
in the URL (`?lang=de`). The portal calls itself "Privacy portal".

## Commands

Run from `workers/core` (or with `pnpm --filter @consentedge/core`).

```sh
pnpm build          # vite build --mode admin && --mode user, into dist/client/<tree>
pnpm build:watch    # rebuild on change; run `wrangler dev` next to it
pnpm typecheck      # includes svelte-check for dashboard/
pnpm test           # includes the tests in dashboard/test (Node)
pnpm test:e2e       # Playwright, see ../README.md
```

## Layout

| Path                     | What it is                                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `admin/index.html`       | Entry page of the admin dashboard; `user/index.html` likewise                                                                        |
| `src/shared/styles/`     | The whole visual style: `tokens.css` (colours, sizes; light and dark), `base.css`, `components.css`                                  |
| `src/shared/i18n/`       | The message catalogue (`messages.en.ts`, `messages.de.ts`), `translate.ts` (pure), `locale.svelte.ts`                                |
| `src/shared/api/`        | The HTTP client: JSON, problem documents as `ApiError`                                                                               |
| `src/shared/lib/`        | Logic without markup: diff, `policy-diff.ts`, `trace-recorder.ts`, `replay.ts`, Markdown reader, router, durations, deadlines        |
| `src/shared/components/` | Components both dashboards use: `Markdown`, `DiffView`, `Toggle`, `Confirm`, `Loaded`, `Problem`, …                                  |
| `src/admin/`             | `App.svelte` (frame, routes, setup banner), `api.ts`, logic (`*-form.ts`, `policy-editor.ts`, `findings.ts`, `waiting.ts`), `views/` |
| `src/user/`              | `App.svelte`, `app.svelte.ts` (session), `api.ts`, `choice-view.ts`, `components/` (`DeclarationCard`, `Guidance`), `views/`         |
| `test/`                  | Unit tests of the logic, and component tests rendered on the server side                                                             |

## Admin views

| Path                               | View                      | What it does                                                                                                                                       |
| ---------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                                | `Overview`                | Pending versions, findings nothing declares, requests, open deletion tasks, records that wait for delivery, the log, the setup checks              |
| `/setup`                           | `Setup`                   | Four steps: privacy contact (required), template variable values, rights sections, review                                                          |
| `/apps`, `/apps/new`, `/apps/:app` | `Apps`, `AppEdit`         | Sites: key set, endpoints, middleware origin, consent validity and ask-again lead, CSP mode, regional rules with review status, variables, contact |
| `/policy`, `/policy/:app`          | `Policy`                  | What waits for a decision across sites; every version of one site                                                                                  |
| `/policy/:app/:number`             | `PolicyDetail`            | Facts, tier and reasons, broken revision rules, notes, each declaration's zones and deletion rules, diff, the text as served; approve and reject   |
| `/policy/:app/edit`                | `PolicyEditor`            | The policy of a site without the SDK: text with line numbers, declaration form, live validation, comparison                                        |
| `/findings`                        | `Findings`                | Findings, drift, CSP violations; add a finding to a declaration of an authored policy                                                              |
| `/records`                         | `Records`                 | Record search, export of one party                                                                                                                 |
| `/records/:app/:id`                | `Proof`                   | Proof of consent: verification, replay, button, landing point, proof of read                                                                       |
| `/requests`, `/processing`, `/log` | `Requests`, `Ropa`, `Log` | Requests with deadlines and their open deletion tasks, the processing record, log verification                                                     |
| `/tasks`                           | `Tasks`                   | Deletion tasks: where the data is, the reference, the instructions; the privacy contact marks one done after a confirmation                        |

How the parts work:

- **Validation is the schema package's.** The editor never checks a value itself. The text is
  parsed with `parsePrivacyMd` on every change. The declaration form builds a candidate file with
  `formatPrivacyMd` from its fields and parses that; an issue's attribute is read from the line the
  parser names (`issueField`). The form is available only while the text parses, and applying it
  rewrites the file in canonical form. Issue messages are the parser's and are in English in both
  languages.
- **Zones and deletion rules** are fields of the declaration form like the other attributes:
  zones as a list, deletion rules as rows (target, pattern, who deletes, text, and a link for a
  rule for the user). A row that was never filled in is not written. `DeclarationFacts` lists
  them for a version; the text and link of a rule are shown as plain text.
- **The two periods.** The site form has the validity and the ask-again lead. `periodsIssue`
  says with the schema package's `periodsProblem` when the lead is not shorter than the
  validity; core decides.
- **Waiting records.** `waitingRows` and `waitingTotal` turn `GET /admin/api/waiting` into the
  overview's table: core's own count first, then what the middleware and the app of each site
  last reported.
- **Comparison while writing** uses `comparePolicies` in the browser against the version in force,
  without the history of earlier versions. Core's comparison decides at approval.
  `fixRevisions` sets the revisions the revision rules ask for. A revision raised by hand stays: the
  comparison shows it as a note (protocol §5).
- **Diff.** `policySections` turns a `PRIVACY.md` into sections (header, free text, one per
  declaration with its attribute lines); `diffSections` compares them.
- **Who writes a policy** (`siteKind`): the source of a site's newest version. `served`: the app
  owns it, the editor warns and findings say the app's own `PRIVACY.md` must change. `authored` or
  none: the editor and "Add to a declaration" are offered. A change starts from the newest version
  that is pending, approved or in force (`editBase`).
- **Replay.** `ProofReplay` draws an SVG in page coordinates, to scale: the window as scrolled,
  the pointer's way, the button's rectangle with its text, the end of the policy, the landing
  point. `replay.ts` computes a frame for a time; it opens at the press.

## Portal views

| Path                             | View                      | What it does                                                                                                                 |
| -------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `/`                              | `Choices`                 | Declarations grouped by category, each block's text next to its switch, its zones, and what is left to do after a withdrawal |
| `/versions`, `/versions/:number` | `Versions`, `VersionView` | The versions that were in force, as served to this visitor                                                                   |
| `/requests`                      | `Requests`                | Export and erasure requests, with open manual deletion steps and guidance                                                    |
| `/history`                       | `History`                 | The party's own records                                                                                                      |

- **Proof of consent.** `Choices` starts `recordPage(window)` when it is shown. It records pointer
  movement, touch and scroll gestures and the class of each key press, in memory, and sends
  nothing. A press on a switch that allows makes the proof (`proofOfPress`): surface `portal`,
  button `confirm`, the trace cut at the press, thinned and summarised with the schema package's
  functions. The page counts as shown anew after each consent.
  - The button's text in the proof is the switch's accessible name, `Allow: <title of the block>`.
  - `policyEnd` is the lower edge of the block's text in the page.
  - A scroll the browser has not announced yet is recorded before the next sample.
  - A press that left no pointer or key sample (assistive technology) is recorded as one key
    press of class Enter. A pointer that did not go down on the switch is never passed off as
    the press.
- **Withdrawal is as easy as granting**: the same switch, one press each, no dialog.
- A declaration the Global Privacy Control signal refuses says so and can still be switched on.
- **Deletion guidance** (`Guidance.svelte`). After a withdrawal, and with an erasure request,
  the portal shows what the policy leaves for the user to delete themselves: the text of each
  rule as plain text, and its link only when it is a web address. An erasure that waits for
  manual deletion steps says how many are open.

## Rules

- **Types of the APIs are core's.** `src/admin/api.ts` and `src/user/api.ts` import the response
  shapes as types from `../src/admin/types.ts`, `../src/user/types.ts` and their neighbours.
  Those modules must stay free of bindings, or `svelte-check` starts reporting the Worker's files.
- **No third-party requests.** No web fonts, CDNs, analytics or remote images. Core's content
  security policy enforces it, and the end-to-end tests fail on any request to another origin.
  The Markdown reader does not render images.
- **Every text is a message.** Views call `t("key")`; enumeration values go through
  `label("group", value)`, which shows an unknown value as it is. English is the reference; the
  German catalogue is typed to have exactly its keys, and a test compares the placeholders. To add
  a language, add a catalogue and name it in `LOCALES`.
- **Policy text is never markup.** `parseMarkdown` produces a tree and `Markdown.svelte` renders
  elements; there is no `{@html}` anywhere.
- **Styles are classes from the three style sheets.** Components carry no `<style>`. bits-ui
  supplies behaviour (switch, alert dialog, tabs); its parts get our classes.
- **Accessibility.** Every control has a label; errors are `role="alert"`, results `role="status"`;
  a new view moves focus to its heading; state is always in words, colour only repeats it;
  focus is always visible; motion respects `prefers-reduced-motion`.

## Not built

- The redirect to an OpenID Connect provider for the admin sign-in (only the token hand-over).
- Admin views for plugins and evidence exports. Waiting records are shown as counts and ages
  on the overview; there is no list of the single messages.
- The deletion task list has no link from a request to its tasks: the router keeps no query.
- Editing free text through a form: text outside declarations is edited in the text field.
- A lookup of findings in a catalogue of declaration templates.
- Granting several declarations in one act in the portal: each switch is one consent record.
- Component tests in a browser environment: components are tested by server-side rendering and
  through the end-to-end tests.
