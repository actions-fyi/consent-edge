/**
 * Subjects and purposes for display.
 */
import { parsePurpose, parseSubject } from "@consentedge/schema";
import type { SubjectKind } from "@consentedge/schema";

/** A subject ID taken apart for display; `kind` is null if the ID is not well-formed. */
export interface SubjectView {
  kind: SubjectKind | null;
  /** The app's own ID of the person or organisation, or the device ID. */
  id: string;
}

/** Takes a subject ID apart. */
export function describeSubject(subject: string): SubjectView {
  const parsed = parseSubject(subject);
  return parsed ? { kind: parsed.kind, id: parsed.id } : { kind: null, id: subject };
}

/** A purpose's own name without the app it belongs to: `shop/newsletter` gives `newsletter`. */
export function purposeName(purpose: string): string {
  return parsePurpose(purpose)?.name ?? purpose;
}

/** A name such as `order-history` as a title: `Order history`. */
export function titleFromName(name: string): string {
  const words = name.replaceAll(/[-_.]+/g, " ").trim();
  return words === "" ? name : words.charAt(0).toUpperCase() + words.slice(1);
}
