/**
 * A purpose as the privacy centre shows it: what the switch says and whether it can be used.
 */
import { parseMarkdown, splitTitle, type Block } from "../shared/lib/markdown.ts";
import { purposeName, titleFromName } from "../shared/lib/subject.ts";
import type { ChoiceView, DocumentInForce } from "./api.ts";

/** What a purpose's switch shows. */
export interface SwitchView {
  /** Whether consent is in effect: granted for the purpose's current revision. */
  on: boolean;
  /** Whether the user can use the switch now. */
  usable: boolean;
  /**
   * Why not: the refusal core names, or `purpose_disabled` when the deployment does not offer the
   * purpose (it can then not be switched on, but a consent given earlier can still be withdrawn).
   */
  blocked: string | null;
  /** The purpose changed since consent was given: it does not count any more. */
  outdated: boolean;
}

/**
 * The state of a consent purpose's switch. Switching off is possible whenever the switch is on
 * and the session may decide (withdrawing is as easy as granting); switching on also needs the
 * purpose to be enabled.
 */
export function switchView(choice: ChoiceView): SwitchView {
  const outdated = choice.grant?.state === "outdated";
  const on = choice.grant?.state === "granted";
  if (!choice.canChange) return { on, usable: false, blocked: choice.refusal, outdated };
  if (!on && !choice.enabled) return { on, usable: false, blocked: "purpose_disabled", outdated };
  return { on, usable: true, blocked: null, outdated };
}

/** A purpose's heading and text: the heading is the section's own, or made from the purpose ID. */
export function purposeText(choice: ChoiceView): { title: string; body: Block[] } {
  const { title, body } = splitTitle(parseMarkdown(choice.section?.text ?? ""));
  return { title: title ?? titleFromName(purposeName(choice.purpose)), body };
}

/**
 * The published version the user has in front of them when deciding on a purpose: the version in
 * force that contains the purpose's text, the privacy notice first. Undefined if none does.
 */
export function policyShown(
  choice: ChoiceView,
  documents: readonly DocumentInForce[],
): string | undefined {
  const hash = choice.section?.hash;
  if (hash === undefined) return undefined;
  const containing = documents.filter((document) =>
    document.sections.some((section) => section.hash === hash),
  );
  return (containing.find((document) => document.document === "privacy_notice") ?? containing[0])
    ?.id;
}

/** Purposes the user decides on (consent), and purposes that run on another basis. */
export function groupChoices(choices: readonly ChoiceView[]): {
  consent: ChoiceView[];
  other: ChoiceView[];
} {
  return {
    consent: choices.filter((choice) => choice.instrument === "consent"),
    other: choices.filter((choice) => choice.instrument !== "consent"),
  };
}

/**
 * Whether a document is one the user is asked to accept. The privacy notice never is: it informs,
 * and showing it is recorded as `notice_shown` (legal rule N2).
 */
export function asksForAcceptance(
  document: string,
  prompts: readonly { kind: string; document?: string }[],
): boolean {
  if (document === "privacy_notice") return false;
  return prompts.some((prompt) => prompt.kind === "acceptance" && prompt.document === document);
}

/** Whether showing a document should be recorded: it changed and the user has not seen it yet. */
export function owesNotice(
  document: string,
  prompts: readonly { kind: string; document?: string }[],
): boolean {
  return prompts.some((prompt) => prompt.kind === "notice" && prompt.document === document);
}
