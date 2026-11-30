/**
 * A `PRIVACY.md` as the sections a comparison shows: the header, each run of free text, and each
 * declaration with its attributes and its text block (protocol §3).
 */
import { declarationDefinition, parsePrivacyMd } from "@consentedge/schema";
import type { Declaration, Policy } from "@consentedge/schema";
import type { DiffSection } from "./diff.ts";

const list = (name: string, values: readonly string[]): string[] =>
  values.length === 0 ? [] : [`${name}: ${values.join(", ")}`];

/** The attributes of a declaration as `name: value` lines, in the order of the format. */
export function definitionLines(declaration: Declaration): string[] {
  const definition = declarationDefinition(declaration);
  return [
    `revision: ${definition.revision}`,
    `optional: ${definition.optional}`,
    `owner: ${definition.owner}`,
    `category: ${definition.category}`,
    ...list("jurisdiction", definition.jurisdiction),
    ...list("depends-on", definition.dependsOn),
    ...Object.entries(definition.data).map(
      ([item, operations]) => `data: ${item} = ${operations.join(", ")}`,
    ),
    ...list("recipients", definition.recipients),
    ...list("hosts", definition.hosts),
    ...list("scripts", definition.scripts),
    ...(definition.retention === undefined ? [] : [`retention: ${definition.retention}`]),
    ...list("cookies", definition.cookies),
    ...list("storage", definition.storage),
  ];
}

/** The header of a policy as lines: its locale and the categories it adds. */
export function headerLines(policy: Pick<Policy, "locale" | "categories">): string[] {
  return [
    `locale: ${policy.locale}`,
    ...policy.categories.map(
      (category) =>
        `category: ${category.id} = ${category.base}${
          category.label === undefined ? "" : ` "${category.label}"`
        }`,
    ),
  ];
}

/** What the header section and a declaration's section are called in a comparison. */
export const HEADER_TITLE = "consentedge:policy";

/**
 * The sections of a `PRIVACY.md`, in document order. A declaration is one section, named by its
 * ID, with its attributes above its text. Content that does not parse is split at empty lines,
 * so that it can still be compared.
 */
export function policySections(content: string): DiffSection[] {
  const parsed = parsePrivacyMd(content);
  if (!parsed.ok) {
    return content
      .replaceAll(/\r\n?/g, "\n")
      .split(/\n{2,}/)
      .map((text) => text.trim())
      .filter((text) => text !== "")
      .map((text) => ({ hash: text, text }));
  }
  const { policy } = parsed;
  const header = headerLines(policy).join("\n");
  const sections: DiffSection[] = [
    { hash: `header\n${header}`, title: HEADER_TITLE, text: header },
  ];
  const byId = new Map(policy.declarations.map((declaration) => [declaration.id, declaration]));
  for (const part of policy.body) {
    if ("text" in part) {
      sections.push({ hash: `text\n${part.text}`, text: part.text });
      continue;
    }
    const declaration = byId.get(part.declaration);
    if (!declaration) continue;
    const lines = definitionLines(declaration).join("\n");
    const text = declaration.text === "" ? lines : `${lines}\n\n${declaration.text}`;
    sections.push({ hash: `declaration\n${declaration.id}\n${text}`, title: declaration.id, text });
  }
  return sections;
}
