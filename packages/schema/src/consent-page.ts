/**
 * The consent page as data: its buttons, their meaning, and what a press makes of the boxes
 * (protocol §12, "Consent page").
 */
import type { DeclarationId } from "./identifiers.ts";
import type { ConsentedgeSectionLanguage } from "./own-section.ts";

/** The buttons of the consent page, in the order they are shown. */
export const CONSENT_BUTTON_IDS = ["allow_all", "only_required", "allow_selected"] as const;
/** One of {@link CONSENT_BUTTON_IDS}. */
export type ConsentButtonId = (typeof CONSENT_BUTTON_IDS)[number];

/** One button of the consent page. */
export interface ConsentButton {
  id: ConsentButtonId;
  /** What a press grants: every offered declaration, none, or the boxes the party selected. */
  grants: "all" | "none" | "selected";
  /** Buttons of the same prominence look alike. `allow_all` and `only_required` always do. */
  prominence: "primary" | "secondary";
}

/**
 * The button set of the consent page (protocol §12). The page shows the policy with every
 * optional box unselected. The buttons stand below the policy, at its end, so that reaching them
 * is the proof of read. "Allow all" and "Only required" are equally prominent.
 */
export const CONSENT_BUTTONS: readonly ConsentButton[] = [
  { id: "allow_all", grants: "all", prominence: "primary" },
  { id: "only_required", grants: "none", prominence: "primary" },
  { id: "allow_selected", grants: "selected", prominence: "secondary" },
];

/** Where the buttons stand: after the policy, never before or beside it. */
export const CONSENT_BUTTONS_PLACEMENT = "after_policy";

/** The texts of the buttons, and of the button of the merge prompt and the privacy portal. */
export const CONSENT_BUTTON_LABELS: Readonly<
  Record<ConsentedgeSectionLanguage, Readonly<Record<ConsentButtonId | "confirm", string>>>
> = {
  en: {
    allow_all: "Allow all",
    only_required: "Only required",
    allow_selected: "Allow selected",
    confirm: "Confirm",
  },
  de: {
    allow_all: "Alle erlauben",
    only_required: "Nur erforderliche",
    allow_selected: "Auswahl erlauben",
    confirm: "Bestätigen",
  },
};

/**
 * The declarations a press grants (protocol §12), sorted: all offered ones for `allow_all`, none
 * for `only_required`, and for `allow_selected` the selected ones that were offered. A selected
 * declaration whose dependency is offered but not selected is left out: it could not run.
 */
export function consentChoices(
  button: ConsentButtonId,
  offered: readonly { id: DeclarationId; dependsOn: readonly DeclarationId[] }[],
  selected: Iterable<DeclarationId> = [],
): DeclarationId[] {
  const ids = offered.map((declaration) => declaration.id);
  if (button === "allow_all") return ids.toSorted();
  if (button === "only_required") return [];
  let chosen = new Set([...selected].filter((id) => ids.includes(id)));
  for (let changed = true; changed;) {
    const next = new Set(
      offered
        .filter(
          (declaration) =>
            chosen.has(declaration.id) &&
            declaration.dependsOn.every(
              (dependency) => !ids.includes(dependency) || chosen.has(dependency),
            ),
        )
        .map((declaration) => declaration.id),
    );
    changed = next.size !== chosen.size;
    chosen = next;
  }
  return [...chosen].toSorted();
}

/**
 * The warning a page shows when it needs a permission no approved policy version offers
 * (protocol §12, "Before approval"). The API counterpart is `declarationNotOfferedProblem`.
 */
export const NOT_OFFERED_WARNING: Readonly<Record<ConsentedgeSectionLanguage, string>> = {
  en: "Part of this page is not available yet. It needs a permission that this site's privacy policy does not offer so far.",
  de: "Ein Teil dieser Seite ist noch nicht verfügbar. Er benötigt eine Erlaubnis, die die Datenschutzerklärung dieser Website bisher nicht vorsieht.",
};
