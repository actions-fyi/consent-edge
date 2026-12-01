/**
 * Rendering a policy for serving: variables filled, conditions decided for the visitor's
 * jurisdiction, optional blocks with the party's choice (protocol §4).
 */
import {
  baseCategory,
  CATEGORY_LABELS,
  categoryOrder,
  type BaseCategory,
  type CategoryId,
} from "./category.ts";
import type { Policy } from "./declaration.ts";
import type { DataOwner } from "./enums.ts";
import type { GrantState } from "./grant.ts";
import { RESERVED_DECLARATION_ID, type DeclarationId } from "./identifiers.ts";
import { matchesJurisdiction, type Jurisdiction } from "./jurisdiction.ts";
import { consentedgeSectionLanguage, type ConsentedgeSectionLanguage } from "./own-section.ts";
import { renderTemplate, templateVariables, type VariableName } from "./template.ts";

/**
 * The variables a policy uses: every name in its free text and its blocks, in every conditional
 * branch, once, sorted. A policy version is approved with a value for each.
 */
export function policyVariables(policy: Pick<Policy, "body" | "declarations">): VariableName[] {
  const names = new Set<VariableName>();
  const texts = [
    ...policy.body.map((part) => ("text" in part ? part.text : "")),
    ...policy.declarations.map((declaration) => declaration.text),
  ];
  for (const text of texts) for (const name of templateVariables(text)) names.add(name);
  return [...names].toSorted();
}

/** The words of the line that states a party's choice under an optional block. */
export const CHOICE_LABELS: Readonly<
  Record<ConsentedgeSectionLanguage, { label: string; gpc: string } & Record<GrantState, string>>
> = {
  en: {
    label: "Your choice",
    granted: "allowed",
    declined: "not allowed",
    withdrawn: "withdrawn",
    outdated: "to be confirmed again",
    expired: "expired, to be confirmed again",
    none: "not chosen yet",
    gpc: "refused by your browser's Global Privacy Control signal",
  },
  de: {
    label: "Ihre Auswahl",
    granted: "erlaubt",
    declined: "nicht erlaubt",
    withdrawn: "widerrufen",
    outdated: "erneut zu bestätigen",
    expired: "abgelaufen, erneut zu bestätigen",
    none: "noch nicht gewählt",
    gpc: "durch das Global-Privacy-Control-Signal Ihres Browsers abgelehnt",
  },
};

/** What a rendering knows about the party it is for. */
export interface RenderPartyState {
  /**
   * The party's grant state per declaration (`computeGrant`, or the `grants` of a consent state).
   * A declaration that is not named reads `none`.
   */
  choices: Readonly<Record<DeclarationId, GrantState | { state: GrantState } | undefined>>;
  /** The declarations Global Privacy Control refuses for the request (`gpcRefused`). */
  refused?: readonly DeclarationId[];
}

/**
 * The hook for the rights section (protocol §4): given the visitor's jurisdiction and the
 * policy's locale, the Markdown of the section that states the rights people have there, or
 * `null` for none. The text may use variables. consentedge ships no texts for it.
 */
export type RightsSection = (jurisdiction: Jurisdiction, locale: string) => string | null;

/** What a policy is rendered with. */
export interface RenderOptions {
  /** The values of the variables: those the policy version was approved with. */
  variables: Readonly<Record<string, string>>;
  /** The visitor's jurisdiction (`resolveJurisdiction`). */
  jurisdiction: Jurisdiction;
  /** The party's state. Without it no choices are stated. */
  party?: RenderPartyState | undefined;
  /** The rights section for the jurisdiction. */
  rights?: RightsSection | undefined;
  /**
   * If given, only these declarations are rendered; every other declaration is left out. The
   * free text stays. It is how the consent page of a zone shows only what it presents.
   */
  only?: readonly DeclarationId[] | undefined;
}

/** One declaration of a rendered policy. */
export interface DeclarationView {
  id: DeclarationId;
  revision: number;
  optional: boolean;
  owner: DataOwner;
  category: CategoryId;
  dependsOn: DeclarationId[];
  /** The declaration's zones; empty when it is active on the whole site. */
  zones: string[];
  /** The declaration's block as rendered. Empty when it has none. */
  markdown: string;
  /** The party's choice. Present for optional declarations when a party state was given. */
  choice?: GrantState;
  /** True when Global Privacy Control refuses the declaration for this request. */
  gpcRefused?: true;
}

/** The declarations of one category. */
export interface CategoryView {
  id: CategoryId;
  /** The base category it behaves like. */
  base: BaseCategory;
  /** The name to show: the policy's label, or the base category's in the policy's language. */
  label: string;
  /** The declarations that apply in the jurisdiction, in document order. */
  declarations: DeclarationView[];
}

/** One part of a rendered policy, in document order. */
export type ViewPart =
  | { kind: "text"; markdown: string }
  | { kind: "declaration"; id: DeclarationId }
  | { kind: "rights"; markdown: string };

/** A rendered policy in structured form, for a consumer that makes its own HTML. */
export interface PolicyView {
  app: string;
  locale: string;
  jurisdiction: Jurisdiction;
  /** The parts in document order. A declaration is looked up in `categories`. */
  parts: ViewPart[];
  /**
   * The declarations that apply in the jurisdiction, grouped by category, in the order of
   * `categoryOrder`. Categories without such a declaration are left out.
   */
  categories: CategoryView[];
}

/** The result of {@link renderPolicy}. */
export type RenderResult =
  | { ok: true; markdown: string; view: PolicyView }
  | {
      ok: false;
      /** The variables the rendering needs that have no value, sorted. */
      missing: VariableName[];
    };

/**
 * Renders a policy as it is served (protocol §4). Produces Markdown and the same content in
 * structured form; no HTML.
 *
 * - Every text is rendered with the template language (`renderTemplate`): conditions are decided
 *   for the jurisdiction, variables filled from `variables`. If a variable of a kept branch has
 *   no value, nothing is rendered and the missing names are returned: a variable is never left
 *   empty.
 * - A declaration whose jurisdiction does not cover the visitor's is left out: its feature is
 *   not available there. With `only`, every declaration that is not listed is left out too.
 * - With `party`, each optional block is followed by a line that states the party's choice
 *   (`**Your choice:** allowed`), in German for a `de` locale and in English otherwise, and the
 *   view carries the choice.
 * - With `rights`, the section it returns follows the policy's own parts, before a declaration
 *   with the reserved ID if the policy ends with one (`withConsentedgeSection`).
 * - The Markdown is the parts in document order, separated by one empty line, ending with one
 *   `LF`. It contains no consentedge comments. Parts that render empty are left out.
 *
 * The policy is expected to be valid (`validatePolicy`). Values are inserted as they are: the
 * consumer that turns the Markdown into HTML must treat it as untrusted.
 */
export function renderPolicy(policy: Policy, options: RenderOptions): RenderResult {
  const missing = new Set<VariableName>();
  const fill = (text: string): string => {
    const rendered = renderTemplate(text, options);
    for (const name of rendered.missing) missing.add(name);
    return rendered.text.replace(/^\n+|\n+$/g, "");
  };
  const language = consentedgeSectionLanguage(policy.locale);
  const labels = CHOICE_LABELS[language];
  const byId = new Map(policy.declarations.map((declaration) => [declaration.id, declaration]));
  const refused = new Set(options.party?.refused);

  const parts: ViewPart[] = [];
  const chunks: string[] = [];
  const views = new Map<CategoryId, DeclarationView[]>();
  const rights = options.rights?.(options.jurisdiction, policy.locale) ?? null;
  const lastPart = policy.body.at(-1);
  const rightsBefore =
    lastPart && "declaration" in lastPart && lastPart.declaration === RESERVED_DECLARATION_ID
      ? policy.body.length - 1
      : policy.body.length;
  const placeRights = (): void => {
    if (rights === null) return;
    const markdown = fill(rights);
    if (markdown === "") return;
    parts.push({ kind: "rights", markdown });
    chunks.push(markdown);
  };

  policy.body.forEach((part, index) => {
    if (index === rightsBefore) placeRights();
    if ("text" in part) {
      const markdown = fill(part.text);
      if (markdown === "") return;
      parts.push({ kind: "text", markdown });
      chunks.push(markdown);
      return;
    }
    const declaration = byId.get(part.declaration);
    if (!declaration) return;
    if (!matchesJurisdiction(declaration.jurisdiction, options.jurisdiction)) return;
    if (options.only !== undefined && !options.only.includes(declaration.id)) return;
    const view: DeclarationView = {
      id: declaration.id,
      revision: declaration.revision,
      optional: declaration.optional,
      owner: declaration.owner,
      category: declaration.category,
      dependsOn: [...declaration.dependsOn],
      zones: [...declaration.zones],
      markdown: fill(declaration.text),
    };
    if (options.party && declaration.optional) {
      const choice = Object.hasOwn(options.party.choices, declaration.id)
        ? options.party.choices[declaration.id]
        : undefined;
      view.choice = (typeof choice === "object" ? choice.state : choice) ?? "none";
      if (refused.has(declaration.id)) view.gpcRefused = true;
    }
    views.set(declaration.category, [...(views.get(declaration.category) ?? []), view]);
    parts.push({ kind: "declaration", id: declaration.id });
    const choice =
      view.choice === undefined
        ? []
        : [`**${labels.label}:** ${view.gpcRefused ? labels.gpc : labels[view.choice]}`];
    const chunk = [...(view.markdown === "" ? [] : [view.markdown]), ...choice].join("\n\n");
    if (chunk !== "") chunks.push(chunk);
  });
  if (rightsBefore === policy.body.length) placeRights();

  if (missing.size > 0) return { ok: false, missing: [...missing].toSorted() };
  const order = [...new Set([...categoryOrder(policy.categories), ...views.keys()])];
  const categories: CategoryView[] = order.flatMap((id) => {
    const declarations = views.get(id);
    if (!declarations) return [];
    const base = baseCategory(id, policy.categories) ?? "necessary";
    const label =
      policy.categories.find((entry) => entry.id === id)?.label ??
      (id === base ? CATEGORY_LABELS[language][base] : id);
    return [{ id, base, label, declarations }];
  });
  return {
    ok: true,
    markdown: `${chunks.join("\n\n")}\n`,
    view: {
      app: policy.app,
      locale: policy.locale,
      jurisdiction: options.jurisdiction,
      parts,
      categories,
    },
  };
}
