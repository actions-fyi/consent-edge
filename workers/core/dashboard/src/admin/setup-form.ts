/**
 * The setup wizard's form as data: what the fields hold and what is sent to core.
 */
import type { SetupInput } from "./api.ts";

/** The controller details the wizard asks for by name. Each is the variable `controller.<name>`. */
export const CONTROLLER_FIELDS = ["name", "address", "email"] as const;

/** A further template variable. */
export interface VariableRow {
  name: string;
  value: string;
}

/** What the wizard's fields hold. */
export interface SetupDraft {
  privacyContact: string;
  /** Comma-separated, e.g. `en, de`. */
  locales: string;
  /** Comma-separated, e.g. `EU`. */
  regions: string;
  /** Values by controller field. */
  controller: Record<string, string>;
  extra: VariableRow[];
}

/** The entries of a comma- or space-separated list, without duplicates. */
export function listOf(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).filter((entry) => entry !== ""))];
}

/**
 * The body of `PUT /setup` for a draft. Empty lists are left out, so core keeps what it has;
 * variables without a name or a value are dropped.
 */
export function setupInput(draft: SetupDraft): SetupInput {
  const variables: Record<string, string> = {};
  for (const field of CONTROLLER_FIELDS) {
    const value = draft.controller[field]?.trim() ?? "";
    if (value !== "") variables[`controller.${field}`] = value;
  }
  for (const row of draft.extra) {
    const name = row.name.trim();
    if (name !== "" && row.value.trim() !== "") variables[name] = row.value.trim();
  }
  const locales = listOf(draft.locales);
  const regions = listOf(draft.regions);
  return {
    privacyContact: draft.privacyContact.trim(),
    ...(locales.length === 0 ? {} : { locales }),
    ...(regions.length === 0 ? {} : { regions }),
    variables,
  };
}
