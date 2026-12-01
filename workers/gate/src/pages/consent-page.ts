/**
 * The consent page (protocol §12, "The consent page"): a full page that shows the policy with
 * every optional box unselected and the buttons below it, at its end.
 */
import {
  CONSENT_BUTTON_LABELS,
  CONSENT_BUTTONS,
  GATE_WELL_KNOWN,
  type DeclarationId,
  type PolicyView,
} from "@consentedge/schema";
import type { Session } from "../session.ts";
import { CONSENT_JS } from "./assets.generated.ts";
import { pageResponse } from "./layout.ts";
import { escapeHtml } from "./markdown.ts";
import { policyHtml } from "./policy-view.ts";

/** What the consent page's script needs to submit a choice. */
export interface ConsentPageData {
  /** Where the choice is posted. */
  post: string;
  /** True when the page shows a policy whose end is the proof of read. */
  policy: boolean;
  /** The page to go to after the choice. */
  return: string;
  /** Sent back with the choice, so a page that is out of date is noticed. */
  echo: Record<string, unknown>;
  failed: string;
  changed: string;
}

/**
 * Builds the consent page for a session that has a policy and something to present: `offer`
 * are the optional declarations that get a box, `present` those and the required declarations
 * of a zone, which are shown without one. `token` is the page token the page posts back with
 * the choice.
 */
export function consentPage(
  session: Session,
  view: PolicyView,
  shown: { offer: readonly DeclarationId[]; present: readonly DeclarationId[] },
  returnTo: string,
  token: string,
): Response {
  const { offer } = shown;
  const { texts, language } = session;
  const version = session.bundle?.version;
  const labels = CONSENT_BUTTON_LABELS[language];
  const buttons = CONSENT_BUTTONS.map(
    (button) =>
      `<button type="button" class="${button.prominence}" data-button="${button.id}">${escapeHtml(labels[button.id])}</button>`,
  ).join("\n");
  const body = `<a class="skip" href="#choice">${escapeHtml(texts.skip)}</a>
<main>
<header class="top">
<p class="eyebrow">${escapeHtml(new URL(session.runtime.config.siteOrigin).host)}</p>
<h1>${escapeHtml(texts.consentTitle)}</h1>
<p class="lede">${escapeHtml(texts.consentIntro)}</p>
</header>
<form id="consentedge-form" novalidate>
<article class="policy" id="consentedge-policy">
${policyHtml({ view, texts, language, offer: new Set(offer) })}
</article>
<section class="panel actions" id="choice" aria-labelledby="choice-title">
<h2 id="choice-title">${escapeHtml(texts.buttonsLabel)}</h2>
<p class="hint">${escapeHtml(texts.buttonsHint)}</p>
<div class="buttons">
${buttons}
</div>
<p class="status" id="consentedge-status" role="alert" hidden></p>
<noscript><p class="notice">${escapeHtml(texts.noScript)}</p></noscript>
<p class="meta"><span>${escapeHtml(version ? texts.version(version.number) : "")}</span><span>${escapeHtml(texts.consentReask)}</span></p>
</section>
</form>
</main>`;
  const data: ConsentPageData = {
    post: GATE_WELL_KNOWN.consent,
    policy: true,
    return: returnTo,
    echo: {
      version: version?.number ?? 0,
      root: version?.root ?? "",
      offered: [...offer],
      presented: [...shown.present],
      token,
    },
    failed: texts.failed,
    changed: texts.changed,
  };
  return pageResponse({
    lang: session.bundle?.policy.locale ?? language,
    title: texts.consentTitle,
    body,
    data,
    scripts: [CONSENT_JS],
  });
}
