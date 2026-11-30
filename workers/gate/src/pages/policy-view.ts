/**
 * A rendered policy (protocol §4) as HTML, shared by the consent page and the policy page.
 *
 * The text keeps its order. The declarations are shown together, grouped by category, at the
 * place of the first declaration: required ones as plain sections, optional ones as boxes.
 */
import {
  CHOICE_LABELS,
  type ConsentedgeSectionLanguage,
  type DeclarationId,
  type DeclarationView,
  type PolicyView,
} from "@consentedge/schema";
import { escapeHtml, firstHeading, renderMarkdown } from "./markdown.ts";
import type { Texts } from "./texts.ts";

/** The name a declaration is shown under: the first heading of its block, or its ID. */
export function declarationTitle(declaration: Pick<DeclarationView, "id" | "markdown">): string {
  return firstHeading(declaration.markdown) ?? declaration.id;
}

/** The titles of every declaration of a view, by ID. */
export function declarationTitles(view: PolicyView): Map<DeclarationId, string> {
  return new Map(
    view.categories.flatMap((category) =>
      category.declarations.map((declaration) => [declaration.id, declarationTitle(declaration)]),
    ),
  );
}

/** The words for a party's choice on one declaration. */
export function choiceText(
  declaration: Pick<DeclarationView, "choice" | "gpcRefused">,
  language: ConsentedgeSectionLanguage,
): string {
  const labels = CHOICE_LABELS[language];
  return declaration.gpcRefused ? labels.gpc : labels[declaration.choice ?? "none"];
}

/** How a policy is shown. */
export interface PolicyHtmlOptions {
  view: PolicyView;
  texts: Texts;
  language: ConsentedgeSectionLanguage;
  /**
   * The declarations that get a box to tick, unselected: what the consent page offers. Every
   * other optional declaration states the party's choice instead.
   */
  offer: ReadonlySet<DeclarationId>;
}

function declarationHtml(
  declaration: DeclarationView,
  titles: ReadonlyMap<DeclarationId, string>,
  options: PolicyHtmlOptions,
): string {
  const { texts, language } = options;
  const id = escapeHtml(declaration.id);
  const body = renderMarkdown(declaration.markdown, { headingOffset: 1 });
  if (!declaration.optional) {
    return `<section class="decl required" id="d-${id}">
<div class="decl-body">${body}</div>
<div class="decl-foot"><span class="tag">${escapeHtml(texts.required)}</span></div>
</section>`;
  }
  const title = titles.get(declaration.id) ?? declaration.id;
  let foot: string;
  if (options.offer.has(declaration.id)) {
    const needs = declaration.dependsOn.filter((dependency) => options.offer.has(dependency));
    const names = needs.map((dependency) => titles.get(dependency) ?? dependency).join(", ");
    foot = `<label class="check"><input type="checkbox" name="declaration" value="${id}" data-depends="${escapeHtml(needs.join(" "))}"><span>${escapeHtml(texts.allow(title))}</span></label>${
      needs.length > 0 ? `<p class="note">${escapeHtml(texts.needs(names))}</p>` : ""
    }`;
  } else {
    foot = `<span class="state">${escapeHtml(CHOICE_LABELS[language].label)}: ${escapeHtml(choiceText(declaration, language))}</span>`;
  }
  return `<section class="decl optional" id="d-${id}">
<div class="decl-body">${body}</div>
<div class="decl-foot"><span class="tag">${escapeHtml(texts.optional)}</span>${foot}</div>
</section>`;
}

/** Renders the policy. Every value is escaped; the Markdown is treated as untrusted. */
export function policyHtml(options: PolicyHtmlOptions): string {
  const { view } = options;
  const titles = declarationTitles(view);
  const out: string[] = [];
  let declarationsShown = false;
  for (const part of view.parts) {
    if (part.kind === "declaration") {
      if (declarationsShown) continue;
      declarationsShown = true;
      for (const category of view.categories) {
        out.push(
          `<section class="category"><h2>${escapeHtml(category.label)}</h2>\n${category.declarations
            .map((declaration) => declarationHtml(declaration, titles, options))
            .join("\n")}\n</section>`,
        );
      }
      continue;
    }
    out.push(`<div class="text">${renderMarkdown(part.markdown, { headingOffset: 1 })}</div>`);
  }
  return out.join("\n");
}
