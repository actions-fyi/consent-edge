/**
 * Rendering a policy for serving: variables filled, optional blocks with the party's choice
 * (protocol §4).
 */
import type { Policy } from "./declaration.ts";
import type { DataOwner } from "./enums.ts";
import type { GrantState } from "./grant.ts";
import type { DeclarationId } from "./identifiers.ts";
import { consentedgeSectionLanguage, type ConsentedgeSectionLanguage } from "./own-section.ts";
import { fillVariables, scanVariables, type VariableName } from "./variables.ts";

/** The variables a policy uses: every name in its free text and its blocks, once, sorted. */
export function policyVariables(policy: Pick<Policy, "body" | "declarations">): VariableName[] {
  const names = new Set<VariableName>();
  const texts = [
    ...policy.body.map((part) => ("text" in part ? part.text : "")),
    ...policy.declarations.map((declaration) => declaration.text),
  ];
  for (const text of texts) for (const use of scanVariables(text).uses) names.add(use.name);
  return [...names].toSorted();
}

/** The words of the line that states a party's choice under an optional block. */
export const CHOICE_LABELS: Readonly<
  Record<ConsentedgeSectionLanguage, { label: string } & Record<GrantState, string>>
> = {
  en: {
    label: "Your choice",
    granted: "allowed",
    withdrawn: "refused",
    outdated: "to be confirmed again",
    none: "not chosen yet",
  },
  de: {
    label: "Ihre Auswahl",
    granted: "erlaubt",
    withdrawn: "abgelehnt",
    outdated: "erneut zu bestätigen",
    none: "noch nicht gewählt",
  },
};

/** What a rendering knows about the party it is for. */
export interface RenderPartyState {
  /**
   * The party's grant state per declaration (`computeGrant`, or the `grants` of a consent state).
   * A declaration that is not named reads `none`.
   */
  choices: Readonly<Record<DeclarationId, GrantState>>;
}

/** One declaration of a rendered policy. */
export interface DeclarationView {
  id: DeclarationId;
  revision: number;
  optional: boolean;
  owner: DataOwner;
  category?: string;
  dependsOn: DeclarationId[];
  /** The declaration's block with variables filled. Empty when it has none. */
  markdown: string;
  /** The party's choice. Present for optional declarations when a party state was given. */
  choice?: GrantState;
}

/** The declarations of one category. */
export interface CategoryView {
  /** The category's name; `null` for declarations without one. */
  category: string | null;
  declarations: DeclarationView[];
}

/** One part of a rendered policy, in document order. */
export type ViewPart =
  | { kind: "text"; markdown: string }
  | { kind: "declaration"; id: DeclarationId };

/** A rendered policy in structured form, for a consumer that makes its own HTML. */
export interface PolicyView {
  app: string;
  locale: string;
  /** The parts in document order. A declaration is looked up in `categories`. */
  parts: ViewPart[];
  /**
   * The declarations grouped by category. Categories are in the order in which the document
   * first names them, declarations in document order.
   */
  categories: CategoryView[];
}

/** The result of {@link renderPolicy}. */
export type RenderResult =
  | { ok: true; markdown: string; view: PolicyView }
  | {
      ok: false;
      /** The variables the policy uses that have no value, sorted. */
      missing: VariableName[];
    };

/**
 * Renders a policy as it is served (protocol §4). Produces Markdown and the same content in
 * structured form; no HTML.
 *
 * - Every variable is filled from `variables`. If one has no value, nothing is rendered and the
 *   missing names are returned: a variable is never left empty.
 * - With `party`, each optional block is followed by a line that states the party's choice
 *   (`**Your choice:** allowed`), in German for a `de` locale and in English otherwise, and the
 *   view carries the choice.
 * - The Markdown is the parts in document order, separated by one empty line, ending with one
 *   `LF`. It contains no consentedge comments.
 *
 * The policy is expected to be valid (`validatePolicy`). Values are inserted as they are: the
 * consumer that turns the Markdown into HTML must treat it as untrusted.
 */
export function renderPolicy(
  policy: Policy,
  variables: Readonly<Record<string, string>>,
  party?: RenderPartyState,
): RenderResult {
  const missing = new Set<VariableName>();
  const fill = (text: string): string => {
    const filled = fillVariables(text, variables);
    for (const name of filled.missing) missing.add(name);
    return filled.text;
  };
  const labels = CHOICE_LABELS[consentedgeSectionLanguage(policy.locale)];
  const byId = new Map(policy.declarations.map((declaration) => [declaration.id, declaration]));

  const parts: ViewPart[] = [];
  const chunks: string[] = [];
  const categories: CategoryView[] = [];
  for (const part of policy.body) {
    if ("text" in part) {
      const markdown = fill(part.text);
      parts.push({ kind: "text", markdown });
      chunks.push(markdown);
      continue;
    }
    const declaration = byId.get(part.declaration);
    if (!declaration) continue;
    const view: DeclarationView = {
      id: declaration.id,
      revision: declaration.revision,
      optional: declaration.optional,
      owner: declaration.owner,
      ...(declaration.category === undefined ? {} : { category: declaration.category }),
      dependsOn: [...declaration.dependsOn],
      markdown: fill(declaration.text),
    };
    if (party && declaration.optional) {
      view.choice = Object.hasOwn(party.choices, declaration.id)
        ? (party.choices[declaration.id] ?? "none")
        : "none";
    }
    const name = declaration.category ?? null;
    let category = categories.find((entry) => entry.category === name);
    if (!category) {
      category = { category: name, declarations: [] };
      categories.push(category);
    }
    category.declarations.push(view);
    parts.push({ kind: "declaration", id: declaration.id });
    const choice =
      view.choice === undefined ? [] : [`**${labels.label}:** ${labels[view.choice]}`];
    const chunk = [...(view.markdown === "" ? [] : [view.markdown]), ...choice].join("\n\n");
    if (chunk !== "") chunks.push(chunk);
  }

  if (missing.size > 0) return { ok: false, missing: [...missing].toSorted() };
  return {
    ok: true,
    markdown: `${chunks.join("\n\n")}\n`,
    view: { app: policy.app, locale: policy.locale, parts, categories },
  };
}
