/**
 * The stylesheet of the middleware's own pages: plain CSS, written by hand, no framework and no
 * request to anybody. Light and dark follow the browser; the layout is one readable column that
 * narrows to the screen.
 */
export const STYLES = `
:root {
  color-scheme: light dark;
  --paper: #f4f3ef;
  --sheet: #ffffff;
  --ink: #17191e;
  --soft: #555b67;
  --line: #dcd9d1;
  --accent: #2f48c9;
  --accent-soft: #e9ecfb;
  --strong-bg: #17191e;
  --strong-ink: #ffffff;
  --strong-hover: #30343d;
  --danger: #a3261b;
  --radius: 12px;
}
@media (prefers-color-scheme: dark) {
  :root {
    --paper: #111317;
    --sheet: #191c22;
    --ink: #ebecef;
    --soft: #a3a9b6;
    --line: #2d313a;
    --accent: #a9b5ff;
    --accent-soft: #222842;
    --strong-bg: #ebecef;
    --strong-ink: #111317;
    --strong-hover: #ffffff;
    --danger: #ff9d92;
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font: 1.0625rem/1.6 system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
}
main { max-width: 46rem; margin: 0 auto; padding: 2.5rem 1.25rem 4rem; }
.skip {
  position: absolute; left: 1rem; top: -4rem; z-index: 2;
  background: var(--strong-bg); color: var(--strong-ink);
  padding: .6rem 1rem; border-radius: 8px; text-decoration: none;
}
.skip:focus { top: 1rem; }
a { color: var(--accent); text-underline-offset: .15em; }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; border-radius: 4px; }
.top { margin-bottom: 1.75rem; }
.eyebrow {
  margin: 0 0 .5rem; color: var(--soft);
  font-size: .8125rem; letter-spacing: .08em; text-transform: uppercase;
}
h1 { margin: 0 0 .75rem; font-size: clamp(1.75rem, 1.3rem + 2vw, 2.375rem); line-height: 1.15; letter-spacing: -.015em; }
.lede { margin: 0; color: var(--soft); max-width: 38rem; }
.policy, .panel {
  background: var(--sheet); border: 1px solid var(--line); border-radius: var(--radius);
  padding: 1.75rem clamp(1.1rem, 4vw, 2.25rem);
}
.panel { margin-top: 1.5rem; }
.policy > :first-child, .panel > :first-child, .text > :first-child, .decl-body > :first-child { margin-top: 0; }
.policy > :last-child, .panel > :last-child, .text > :last-child, .decl-body > :last-child { margin-bottom: 0; }
.policy h2 { margin: 2rem 0 .6rem; font-size: 1.375rem; line-height: 1.25; }
.policy h3 { margin: 1.5rem 0 .4rem; font-size: 1.125rem; line-height: 1.3; }
.policy h4, .policy h5, .policy h6 { margin: 1.25rem 0 .3rem; font-size: 1rem; }
.policy p, .policy ul, .policy ol, .policy blockquote, .policy pre { margin: 0 0 1rem; }
.policy ul, .policy ol { padding-left: 1.4rem; }
.policy li + li { margin-top: .25rem; }
.policy blockquote { padding-left: 1rem; border-left: 3px solid var(--line); color: var(--soft); }
.policy code { font: .9em ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: var(--paper); padding: .1em .35em; border-radius: 4px; }
.policy pre { overflow-x: auto; background: var(--paper); padding: .9rem 1rem; border-radius: 8px; }
.policy pre code { padding: 0; background: none; }
.policy hr { border: 0; border-top: 1px solid var(--line); margin: 1.75rem 0; }
.text { overflow-wrap: anywhere; }
.category { margin: 2rem 0; }
.category > h2 {
  display: flex; align-items: baseline; gap: .6rem;
  margin: 0 0 .85rem; padding-bottom: .5rem; border-bottom: 1px solid var(--line);
  font-size: .875rem; letter-spacing: .08em; text-transform: uppercase; color: var(--soft);
}
.decl { border: 1px solid var(--line); border-radius: 10px; margin: 0 0 .85rem; overflow: hidden; }
.decl-body { padding: 1.1rem 1.2rem .35rem; overflow-wrap: anywhere; }
.decl-body h3:first-child { margin-top: 0; }
.decl-foot {
  display: flex; flex-wrap: wrap; align-items: center; gap: .5rem 1rem;
  padding: .7rem 1.2rem; border-top: 1px solid var(--line); background: var(--paper);
  font-size: .9375rem;
}
.tag {
  flex: none; padding: .1rem .55rem; border-radius: 999px; border: 1px solid var(--line);
  font-size: .75rem; letter-spacing: .06em; text-transform: uppercase; color: var(--soft);
}
.optional > .decl-foot .tag { border-color: transparent; background: var(--accent-soft); color: var(--accent); }
.check { display: inline-flex; align-items: center; gap: .6rem; min-height: 2.75rem; font-weight: 600; cursor: pointer; }
.check input { width: 1.35rem; height: 1.35rem; margin: 0; flex: none; accent-color: var(--accent); cursor: pointer; }
.state { font-weight: 600; }
.note { flex-basis: 100%; margin: 0; color: var(--soft); font-size: .875rem; }
.spacer { flex: 1 1 auto; }
.actions { margin-top: 1.5rem; }
.actions h2 { margin: 0 0 .35rem; font-size: 1.25rem; }
.hint { margin: 0 0 1.1rem; color: var(--soft); font-size: .9375rem; }
.buttons { display: grid; grid-template-columns: 1fr 1fr; gap: .75rem; }
button {
  font: inherit; font-weight: 650; line-height: 1.2; cursor: pointer;
  min-height: 3.25rem; padding: .8rem 1.1rem; border-radius: 10px;
  border: 2px solid var(--strong-bg); background: transparent; color: var(--ink);
}
button.primary { background: var(--strong-bg); color: var(--strong-ink); }
button.primary:hover { background: var(--strong-hover); border-color: var(--strong-hover); }
button.secondary { grid-column: 1 / -1; }
button.secondary:hover, button.small:hover { background: var(--accent-soft); }
button.small { min-height: 2.5rem; padding: .4rem .9rem; border-width: 1px; border-color: var(--line); font-weight: 600; font-size: .9375rem; }
button.danger { border-color: var(--danger); color: var(--danger); }
button[disabled] { opacity: .55; cursor: progress; }
.status { margin: 1rem 0 0; color: var(--danger); font-weight: 600; }
.notice { margin: 1rem 0 0; padding: .8rem 1rem; border-radius: 8px; background: var(--accent-soft); }
.meta { margin: 1.5rem 0 0; color: var(--soft); font-size: .875rem; display: flex; flex-wrap: wrap; gap: .4rem 1.25rem; }
.choices { list-style: none; margin: 0; padding: 0; }
.choices li { display: flex; flex-wrap: wrap; align-items: center; gap: .4rem 1rem; padding: .7rem 0; border-top: 1px solid var(--line); }
.choices li:first-child { border-top: 0; }
.choices .name { font-weight: 600; flex: 1 1 14rem; }
.choices form { margin: 0; }
.group { margin: 1.25rem 0 .25rem; font-size: .8125rem; letter-spacing: .08em; text-transform: uppercase; color: var(--soft); }
.row { display: flex; flex-wrap: wrap; gap: .75rem; margin-top: 1.25rem; align-items: center; }
.sides { margin: 0; display: grid; grid-template-columns: auto 1fr; gap: .15rem .9rem; font-size: .9375rem; }
.sides dt { color: var(--soft); }
.sides dd { margin: 0; font-weight: 600; }
details > summary { cursor: pointer; font-weight: 600; min-height: 2.75rem; display: flex; align-items: center; }
@media (max-width: 34rem) {
  main { padding: 1.5rem .9rem 3rem; }
  .buttons { grid-template-columns: 1fr; }
  .policy, .panel { padding: 1.25rem 1rem; }
  .decl-body { padding: 1rem 1rem .25rem; }
  .decl-foot { padding: .65rem 1rem; }
}
@media (prefers-reduced-motion: no-preference) {
  button { transition: background-color .12s ease, border-color .12s ease; }
}
@media (forced-colors: active) {
  .decl, .policy, .panel, button { border-color: CanvasText; }
}
`;
