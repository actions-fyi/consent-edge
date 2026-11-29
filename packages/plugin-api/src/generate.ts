/**
 * Build-time registration (architecture, "Plugins": "Plugins are selected by a build variable and
 * registered through a generated module; Workers cannot load code at runtime").
 *
 * The build variable `CONSENTEDGE_PLUGINS` lists module specifiers, separated by commas or
 * whitespace. Core's build step writes a module that imports each and exports them as one list.
 * Each listed module default-exports a plugin or an array of plugins.
 */

/** The build variable that selects plugins. */
export const PLUGINS_VARIABLE = "CONSENTEDGE_PLUGINS";

// An npm package name with an optional subpath, or a relative path. Nothing that could close the
// string literal it is written into.
const SPECIFIER =
  /^(?:(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:\/[A-Za-z0-9._-]+)*|\.{1,2}(?:\/[A-Za-z0-9._-]+)+)$/;

/**
 * Parses the value of {@link PLUGINS_VARIABLE} into module specifiers, without duplicates, in
 * order. Throws a `TypeError` for anything that is not a package name or a relative path.
 */
export function parsePluginList(value: string | undefined): string[] {
  const specifiers = (value ?? "").split(/[\s,]+/).filter((part) => part !== "");
  for (const specifier of specifiers) {
    if (!SPECIFIER.test(specifier)) {
      throw new TypeError(`Not a module specifier: ${JSON.stringify(specifier)}`);
    }
  }
  return [...new Set(specifiers)];
}

/**
 * The source of the generated module: it imports every selected plugin module and exports
 * `plugins`, the flat list of what they export. With no specifiers the list is empty.
 */
export function renderPluginModule(specifiers: readonly string[]): string {
  const checked = parsePluginList(specifiers.join(","));
  const imports = checked.map(
    (specifier, index) => `import plugin${index} from ${JSON.stringify(specifier)};`,
  );
  const names = checked.map((_specifier, index) => `plugin${index}`);
  return [
    `// Generated from the build variable ${PLUGINS_VARIABLE}. Do not edit.`,
    `import type { Plugin } from "@consentedge/plugin-api";`,
    ...imports,
    "",
    "/** The plugins selected for this build. */",
    `export const plugins: readonly Plugin[] = [${names.join(", ")}].flat();`,
    "",
  ].join("\n");
}
