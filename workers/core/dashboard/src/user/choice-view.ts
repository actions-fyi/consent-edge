/**
 * A declaration in the privacy portal as data: its title and text, what its switch shows, and
 * why it cannot be changed where it cannot (protocol §7, §8).
 */
import type { GrantState } from "@consentedge/schema";
import { parseMarkdown, splitTitle, type Block } from "../shared/lib/markdown.ts";
import { titleFromName } from "../shared/lib/subject.ts";
import type { ChoiceDeclaration, ChoicesView } from "./api.ts";

/** The heading and the text of a declaration's block. */
export interface BlockText {
  /** The block's own leading heading, or a title made from the declaration's ID. */
  title: string;
  /** The text below the heading. Empty when the block has none. */
  body: Block[];
}

/** Takes the block of a declaration apart into its title and its text. */
export function blockText(declaration: Pick<ChoiceDeclaration, "id" | "markdown">): BlockText {
  const { title, body } = splitTitle(parseMarkdown(declaration.markdown));
  return { title: title ?? titleFromName(declaration.id), body };
}

/** The title alone. */
export function blockTitle(declaration: Pick<ChoiceDeclaration, "id" | "markdown">): string {
  return blockText(declaration).title;
}

/** Why a switch cannot be used. */
export type Blocked =
  /** The session may not grant or withdraw for the party: a member, or no authority. */
  | "session"
  /** The party's kind cannot consent to this declaration's data. */
  | "party";

/** What the switch of an optional declaration shows. */
export interface SwitchView {
  /** On exactly when the party's grant reads `granted`. Every other state is off. */
  on: boolean;
  blocked: Blocked | null;
}

/** The switch of a declaration; null for a required one, which has none. */
export function switchView(
  declaration: Pick<ChoiceDeclaration, "optional" | "choice" | "canChoose">,
  mayConsent: boolean,
): SwitchView | null {
  if (!declaration.optional) return null;
  return {
    on: declaration.choice === "granted",
    blocked: !mayConsent ? "session" : !declaration.canChoose ? "party" : null,
  };
}

/** The state of an optional declaration as the card words it; `none` when core sent none. */
export function choiceState(declaration: Pick<ChoiceDeclaration, "choice">): GrantState {
  return declaration.choice ?? "none";
}

/** Every declaration of the view, across categories, in the order shown. */
export function allDeclarations(view: Pick<ChoicesView, "categories">): ChoiceDeclaration[] {
  return view.categories.flatMap((category) => category.declarations);
}

/**
 * The optional declarations a declaration depends on that are not allowed. While one is off,
 * the declaration does not run even when it is allowed itself (protocol §8, rule 7).
 */
export function missingDependencies(
  declaration: Pick<ChoiceDeclaration, "dependsOn">,
  all: readonly ChoiceDeclaration[],
): ChoiceDeclaration[] {
  return declaration.dependsOn.flatMap((id) => {
    const found = all.find((entry) => entry.id === id);
    return found && found.optional && found.choice !== "granted" ? [found] : [];
  });
}

/** How many optional declarations the view has, and how many of them are allowed. */
export function tally(view: Pick<ChoicesView, "categories">): { optional: number; on: number } {
  const optional = allDeclarations(view).filter((entry) => entry.optional);
  return {
    optional: optional.length,
    on: optional.filter((entry) => entry.choice === "granted").length,
  };
}
