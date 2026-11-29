/**
 * The section form as data.
 */
import type { SectionInput } from "./api.ts";
import { listOf } from "./setup-form.ts";

/** What the section form's fields hold. */
export interface SectionDraft {
  document: string;
  text: string;
  owner: "deployer" | "catalogue";
  /** Empty for every app. */
  app: string;
  /** Empty for every locale. */
  locale: string;
  /** Comma-separated; empty for every region. */
  regions: string;
  position: "before" | "after";
  sort: number;
}

/** The body of `POST /sections` or `PUT /sections/:id` for a draft. */
export function sectionInput(draft: SectionDraft): SectionInput {
  const regions = listOf(draft.regions);
  return {
    document: draft.document,
    text: draft.text,
    owner: draft.owner,
    app: draft.app === "" ? null : draft.app,
    locale: draft.locale.trim() === "" ? null : draft.locale.trim(),
    regions: regions.length === 0 ? null : regions,
    position: draft.position,
    sort: Number.isSafeInteger(draft.sort) ? draft.sort : 0,
  };
}
