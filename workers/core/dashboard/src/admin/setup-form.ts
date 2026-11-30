/**
 * The setup wizard's form as data: what the fields hold and what is sent to core.
 */
import type { RightsSectionSetting, SetupInput } from "./api.ts";

/** A template variable with its value. */
export interface VariableRow {
  name: string;
  value: string;
}

/** A rights section as the form holds it. */
export interface RightsRow {
  /** Jurisdiction selectors separated by commas, e.g. `EU, US-CA`. Empty: everywhere. */
  jurisdiction: string;
  /** A locale such as `de`. Empty: every policy locale. */
  locale: string;
  markdown: string;
}

/** What the wizard's fields hold. */
export interface SetupDraft {
  privacyContact: string;
  variables: VariableRow[];
  rights: RightsRow[];
}

/** The variables a new deployment is offered to fill in: who runs the site and how to reach them. */
export const SUGGESTED_VARIABLES = ["controller.name", "controller.address", "controller.email"];

/** The entries of a comma- or space-separated list, without duplicates. */
export function listOf(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).filter((entry) => entry !== ""))];
}

/** Variable rows as the record core takes: rows without a name or a value are dropped. */
export function variablesOf(rows: readonly VariableRow[]): Record<string, string> {
  const variables: Record<string, string> = {};
  for (const row of rows) {
    const name = row.name.trim();
    if (name !== "" && row.value.trim() !== "") variables[name] = row.value.trim();
  }
  return variables;
}

/** A record of variable values as rows, sorted by name. */
export function variableRows(variables: Readonly<Record<string, string>>): VariableRow[] {
  return Object.entries(variables)
    .map(([name, value]) => ({ name, value }))
    .toSorted((a, b) => (a.name < b.name ? -1 : 1));
}

/** The rows of the wizard for stored settings: the stored values, then the suggested names. */
export function setupDraft(settings: {
  privacyContact: string | null;
  variables: Readonly<Record<string, string>>;
  rightsSections: readonly RightsSectionSetting[];
}): SetupDraft {
  const stored = variableRows(settings.variables);
  const known = new Set(stored.map((row) => row.name));
  return {
    privacyContact: settings.privacyContact ?? "",
    variables: [
      ...SUGGESTED_VARIABLES.filter((name) => !known.has(name)).map((name) => ({
        name,
        value: "",
      })),
      ...stored,
    ].toSorted((a, b) => (a.name < b.name ? -1 : 1)),
    rights: settings.rightsSections.map((section) => ({
      jurisdiction: section.jurisdiction.join(", "),
      locale: section.locale ?? "",
      markdown: section.markdown,
    })),
  };
}

/** The rights sections of a draft: sections without text are dropped. */
export function rightsOf(rows: readonly RightsRow[]): RightsSectionSetting[] {
  return rows
    .filter((row) => row.markdown.trim() !== "")
    .map((row) => ({
      jurisdiction: listOf(row.jurisdiction).map((selector) => selector.toUpperCase()),
      locale: row.locale.trim() === "" ? null : row.locale.trim(),
      markdown: row.markdown.trim(),
    }));
}

/** The body of `PUT /setup` for a draft. */
export function setupInput(draft: SetupDraft): SetupInput {
  return {
    privacyContact: draft.privacyContact.trim(),
    variables: variablesOf(draft.variables),
    rightsSections: rightsOf(draft.rights),
  };
}
