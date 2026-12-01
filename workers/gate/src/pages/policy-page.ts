/**
 * The policy page (protocol §12): the approved policy as served to this party, with the party's
 * current choices grouped by category, and the controls to withdraw, to change the choices and
 * to request erasure.
 */
import {
  CHOICE_LABELS,
  deletionLinkProblem,
  GATE_WELL_KNOWN,
  SWITCH_PARAMETER,
  type DeletionGuidance,
  type PolicyView,
} from "@consentedge/schema";
import { consentPath, type Session } from "../session.ts";
import { pageResponse } from "./layout.ts";
import { escapeHtml } from "./markdown.ts";
import { choiceText, declarationTitle, declarationTitles, policyHtml } from "./policy-view.ts";

function choicesPanel(session: Session, view: PolicyView): string {
  const { texts, language } = session;
  const party = session.identity.party;
  // A visitor without a cookie can choose too: the choice makes the cookie.
  const canChange = party === null || (party.state !== null && party.mayConsent);
  const mayWithdraw = party !== null && canChange;
  const { offer, switchable } = session.decisions;
  const groups = view.categories
    .map((category) => {
      const optional = category.declarations.filter((declaration) => declaration.optional);
      if (optional.length === 0) return "";
      const rows = optional
        .map((declaration) => {
          const withdraw =
            mayWithdraw && declaration.choice === "granted"
              ? `<form method="post" action="${GATE_WELL_KNOWN.policy}"><input type="hidden" name="action" value="withdraw"><input type="hidden" name="declaration" value="${escapeHtml(declaration.id)}"><button class="small" type="submit">${escapeHtml(texts.withdraw)}</button></form>`
              : "";
          // What the party declined or withdrew, and what the signal refuses, it can still
          // switch on itself: on a consent page that offers exactly this declaration. What it
          // has not answered yet is behind the link to the consent page below.
          const switchOn =
            canChange && switchable.includes(declaration.id) && !offer.includes(declaration.id)
              ? `<a class="small" data-switch="${escapeHtml(declaration.id)}" href="${escapeHtml(`${consentPath(GATE_WELL_KNOWN.policy)}&${SWITCH_PARAMETER}=${encodeURIComponent(declaration.id)}`)}">${escapeHtml(declaration.gpcRefused ? texts.switchOn : texts.allowNow)}</a>`
              : "";
          return `<li data-declaration="${escapeHtml(declaration.id)}" data-choice="${escapeHtml(declaration.choice ?? "none")}"><span class="name">${escapeHtml(declarationTitle(declaration))}</span><span class="state">${escapeHtml(CHOICE_LABELS[language].label)}: ${escapeHtml(choiceText(declaration, language))}</span>${withdraw}${switchOn}</li>`;
        })
        .join("\n");
      return `<h3 class="group">${escapeHtml(category.label)}</h3>\n<ul class="choices">\n${rows}\n</ul>`;
    })
    .filter((group) => group !== "");
  const mayErase =
    party !== null && (party.kind === "device" || (party.authority ?? []).includes("data.request"));
  const erase = mayErase
    ? `<details><summary>${escapeHtml(texts.erase)}</summary>
<p class="hint">${escapeHtml(texts.eraseHint)}</p>
<form method="post" action="${GATE_WELL_KNOWN.policy}"><input type="hidden" name="action" value="erase"><button class="small danger" type="submit">${escapeHtml(texts.eraseConfirm)}</button></form>
</details>`
    : "";
  const change =
    session.decisions.offer.length > 0
      ? `<a href="${escapeHtml(consentPath(GATE_WELL_KNOWN.policy))}">${escapeHtml(texts.change)}</a>`
      : "";
  return `<section class="panel" id="choices" aria-labelledby="choices-title">
<h2 id="choices-title">${escapeHtml(texts.yourChoices)}</h2>
<p class="hint">${escapeHtml(groups.length > 0 ? texts.yourChoicesIntro : texts.noChoices)}</p>
${groups.join("\n")}
<div class="row">${change}<a href="${escapeHtml(session.runtime.config.portalUrl)}" rel="noopener">${escapeHtml(texts.portal)}</a><a href="/">${escapeHtml(texts.back)}</a></div>
${erase}
</section>`;
}

/**
 * What is left for the user to do after a withdrawal or an erasure request (protocol §12,
 * "Deletion guidance"). The texts and links come from the policy and are treated as untrusted:
 * everything is escaped, and a link is shown only when it is one a deletion rule may carry.
 */
function guidancePanel(
  session: Session,
  view: PolicyView,
  guidance: readonly DeletionGuidance[],
): string {
  if (guidance.length === 0) return "";
  const { texts } = session;
  const titles = declarationTitles(view);
  const rows = guidance
    .map((entry) => {
      const link =
        entry.link !== undefined && deletionLinkProblem(entry.link) === null
          ? ` <a href="${escapeHtml(entry.link)}" rel="noopener noreferrer">${escapeHtml(texts.guidanceLink)}</a>`
          : "";
      return `<li data-guidance="${escapeHtml(entry.declaration)}" data-target="${escapeHtml(entry.pattern)}"><span class="name">${escapeHtml(titles.get(entry.declaration) ?? entry.declaration)}</span><span class="state">${escapeHtml(entry.text)}${link}</span></li>`;
    })
    .join("\n");
  return `<section class="panel" id="guidance" role="status" aria-labelledby="guidance-title">
<h2 id="guidance-title">${escapeHtml(texts.guidanceTitle)}</h2>
<p class="hint">${escapeHtml(texts.guidanceIntro)}</p>
<ul class="choices">
${rows}
</ul>
</section>`;
}

/**
 * Builds the policy page. `notice` is a message shown above the policy, e.g. after erasure.
 * `guidance` is what the user is told to do themselves after a withdrawal or erasure request.
 */
export function policyPage(
  session: Session,
  view: PolicyView,
  notice?: string,
  guidance: readonly DeletionGuidance[] = [],
): Response {
  const { texts, language } = session;
  const version = session.bundle?.version;
  const body = `<main>
<header class="top">
<p class="eyebrow">${escapeHtml(new URL(session.runtime.config.siteOrigin).host)}</p>
<h1>${escapeHtml(texts.policyTitle)}</h1>
<p class="lede">${escapeHtml(version ? texts.version(version.number) : "")}</p>
</header>
${notice ? `<p class="notice" role="status">${escapeHtml(notice)}</p>` : ""}
${guidancePanel(session, view, guidance)}
<article class="policy" id="consentedge-policy">
${policyHtml({ view, texts, language, offer: new Set() })}
</article>
${choicesPanel(session, view)}
</main>`;
  return pageResponse({
    lang: session.bundle?.policy.locale ?? language,
    title: texts.policyTitle,
    body,
  });
}

/** The page shown while the site has no approved policy version. */
export function noPolicyPage(session: Session, notice?: string): Response {
  const { texts } = session;
  return pageResponse({
    lang: session.language,
    title: texts.noPolicyTitle,
    status: notice ? 200 : 503,
    body: `<main>
<header class="top"><h1>${escapeHtml(notice ? texts.policyTitle : texts.noPolicyTitle)}</h1>
<p class="lede">${escapeHtml(notice ?? texts.noPolicy)}</p></header>
<p><a href="/">${escapeHtml(texts.back)}</a></p>
</main>`,
  });
}
