# The dashboards

Two single-page apps, built with Svelte 5 (runes) and bits-ui by Vite and served by core as
static files:

| Dashboard | Served at | Talks to     | Signs in with                                                               |
| --------- | --------- | ------------ | --------------------------------------------------------------------------- |
| Admin     | `/admin/` | `/admin/api` | Cloudflare Access (header on every request), or an ID token in `#id_token=` |
| User      | `/user/`  | `/user/api`  | The app's identity token in `#token=`, exchanged for a session              |

Neither holds data, sets a cookie or writes to browser storage. Tokens that arrive in the URL
fragment are removed from the address bar at once and kept in memory. The chosen language lives
in the URL (`?lang=de`), as does the region the user dashboard asks texts for (`?region=EU`).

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

| Path                     | What it is                                                                                            |
| ------------------------ | ----------------------------------------------------------------------------------------------------- |
| `admin/index.html`       | Entry page of the admin dashboard; `user/index.html` likewise                                         |
| `src/shared/styles/`     | The whole visual style: `tokens.css` (colours, sizes; light and dark), `base.css`, `components.css`   |
| `src/shared/i18n/`       | The message catalogue (`messages.en.ts`, `messages.de.ts`), `translate.ts` (pure), `locale.svelte.ts` |
| `src/shared/api/`        | The HTTP client: JSON, problem documents as `ApiError`                                                |
| `src/shared/lib/`        | Logic without markup: diff, Markdown reader, router, durations, deadlines, fragment tokens            |
| `src/shared/components/` | Components both dashboards use: `Markdown`, `DiffView`, `Toggle`, `Confirm`, `Loaded`, `Problem`, …   |
| `src/admin/`             | `App.svelte` (frame, routes, setup banner), `api.ts`, form logic (`*-form.ts`), `views/`              |
| `src/user/`              | `App.svelte`, `app.svelte.ts` (session), `api.ts`, `purpose-view.ts`, `components/`, `views/`         |
| `test/`                  | Unit tests of the logic, and component tests rendered on the server side                              |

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
- **Section text is never markup.** `parseMarkdown` produces a tree and `Markdown.svelte` renders
  elements; there is no `{@html}` anywhere.
- **Styles are classes from the three style sheets.** Components carry no `<style>`. bits-ui
  supplies behaviour (switch, alert dialog, tabs); its parts get our classes.
- **Accessibility.** Every control has a label; errors are `role="alert"`, results `role="status"`;
  a new view moves focus to its heading; state is always in words, colour only repeats it;
  focus is always visible; motion respects `prefers-reduced-motion`.

## Legal rules the user dashboard implements

The labels are explained in [ARCHITECTURE.md](../../../ARCHITECTURE.md), "Rule labels in comments".

- **N3**: `PurposeCard` puts the published text, the purpose and its basis, the data, the
  retention and the recipients in the same card as the switch, and the switch is described by
  them (`aria-describedby`).
- **C5**: one switch grants and withdraws, each with a single action and no dialog. Withdrawing
  is never blocked. A consent right after a withdrawal is refused by core for the length of the
  skew window (see `../README.md`, "User API"); the card says from when it is possible.
- **Objection** (GDPR Art. 21): a purpose that runs on a legitimate interest or on the terms of
  a public source has an "Object" button where core says the session may object (`canObject`).
  It asks before it records, and afterwards the card says "Stopped: you objected" with the date.
- **Erasure of one purpose's data**: every optional purpose has its own erasure button, shown to
  sessions that may file requests. It files an erasure request with `purpose`, which the app
  answers by erasing what it keeps for that purpose alone.
- **Acceptance for an organisation** (T1): where the person acts within an organisation and its
  acceptance is what a purpose waits for (`acceptanceOwedBy`), the document shows "Accept for the
  organisation", enabled for sessions with `terms.accept`. The person's own acceptance is asked
  separately, and only where it is owed.
- **N2**: the privacy notice has no accept control. When core says the notice is owed
  (`prompts` of kind `notice`), showing the document records `notice_shown`.
  `asksForAcceptance()` never returns true for `privacy_notice`, whatever core sends.
- **T1**: terms and agreements are accepted with a button; reading records nothing.
- **C9**: who may decide is core's answer (`canChange`, `refusal`); the card disables the switch
  and says why.

## Not built

- The redirect to an OpenID Connect provider for the admin sign-in (only the token hand-over).
- Admin views for plugins, evidence exports and the dead-letter queue.
- Taking back an objection (core has no endpoint for it).
- Component tests in a browser environment: components are tested by server-side rendering and
  through the end-to-end tests.
