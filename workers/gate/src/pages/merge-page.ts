/**
 * The identity merge prompt (protocol §7, "Identity merge"): an anonymous visitor signed in, and
 * the two sides cannot be merged without asking. The page offers exactly the conflicting
 * declarations, unselected, and one button.
 */
import {
  CHOICE_LABELS,
  CONSENT_BUTTON_LABELS,
  GATE_WELL_KNOWN,
  type MergeConflict,
  type PolicyView,
} from "@consentedge/schema";
import type { Session } from "../session.ts";
import { CONSENT_JS } from "./assets.generated.ts";
import type { ConsentPageData } from "./consent-page.ts";
import { pageResponse } from "./layout.ts";
import { escapeHtml, renderMarkdown } from "./markdown.ts";
import { declarationTitles } from "./policy-view.ts";

/** Builds the merge prompt for the conflicts core named. `token` is its page token. */
export function mergePage(
  session: Session,
  view: PolicyView,
  conflicts: readonly MergeConflict[],
  returnTo: string,
  token: string,
): Response {
  const { texts, language } = session;
  const labels = CHOICE_LABELS[language];
  const titles = declarationTitles(view);
  const blocks = new Map(
    view.categories.flatMap((category) =>
      category.declarations.map((declaration) => [declaration.id, declaration.markdown]),
    ),
  );
  const items = conflicts
    .map((conflict) => {
      const id = escapeHtml(conflict.declaration);
      const title = titles.get(conflict.declaration) ?? conflict.declaration;
      const reason =
        conflict.kind === "withdrawal_against_grant"
          ? texts.mergeReasonWithdrawal
          : texts.mergeReasonVersions;
      return `<section class="decl optional" id="d-${id}">
<div class="decl-body">${renderMarkdown(blocks.get(conflict.declaration) ?? `## ${conflict.declaration}`, { headingOffset: 1 })}
<dl class="sides">
<dt>${escapeHtml(texts.mergeOnDevice)}</dt><dd>${escapeHtml(labels[conflict.anonymous])}</dd>
<dt>${escapeHtml(texts.mergeInAccount)}</dt><dd>${escapeHtml(labels[conflict.account])}</dd>
</dl>
<p class="note">${escapeHtml(reason)}</p>
</div>
<div class="decl-foot"><span class="tag">${escapeHtml(texts.optional)}</span><label class="check"><input type="checkbox" name="declaration" value="${id}" data-depends=""><span>${escapeHtml(texts.allow(title))}</span></label></div>
</section>`;
    })
    .join("\n");
  const body = `<main>
<header class="top">
<p class="eyebrow">${escapeHtml(new URL(session.runtime.config.siteOrigin).host)}</p>
<h1>${escapeHtml(texts.mergeTitle)}</h1>
<p class="lede">${escapeHtml(texts.mergeIntro)}</p>
</header>
<form id="consentedge-form" novalidate>
<article class="policy">
${items}
</article>
<section class="panel actions" id="choice" aria-labelledby="choice-title">
<h2 id="choice-title">${escapeHtml(texts.buttonsLabel)}</h2>
<div class="buttons">
<button type="button" class="primary secondary" data-button="confirm">${escapeHtml(CONSENT_BUTTON_LABELS[language].confirm)}</button>
</div>
<p class="status" id="consentedge-status" role="alert" hidden></p>
<noscript><p class="notice">${escapeHtml(texts.noScript)}</p></noscript>
</section>
</form>
</main>`;
  const data: ConsentPageData = {
    post: GATE_WELL_KNOWN.merge,
    policy: false,
    return: returnTo,
    echo: {
      version: session.bundle?.version.number ?? 0,
      offered: conflicts.map((conflict) => conflict.declaration).toSorted(),
      token,
    },
    failed: texts.failed,
    changed: texts.changed,
  };
  return pageResponse({
    lang: session.bundle?.policy.locale ?? language,
    title: texts.mergeTitle,
    body,
    data,
    scripts: [CONSENT_JS],
  });
}
