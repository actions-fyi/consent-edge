import { expect, test } from "vitest";
import { parsePluginList, PLUGINS_VARIABLE, renderPluginModule } from "../src/index.ts";

test("the build variable is a list of module specifiers", () => {
  expect(PLUGINS_VARIABLE).toBe("CONSENTEDGE_PLUGINS");
  expect(parsePluginList(undefined)).toEqual([]);
  expect(parsePluginList("  ")).toEqual([]);
  expect(
    parsePluginList("@acme/consentedge-mail, consentedge-sdm/plugin\n./plugins/local.ts"),
  ).toEqual(["@acme/consentedge-mail", "consentedge-sdm/plugin", "./plugins/local.ts"]);
  expect(parsePluginList("a,a,b")).toEqual(["a", "b"]);
});

test("anything that is not a package name or relative path is refused", () => {
  for (const bad of ['a";process.exit()//', "https://example.org/x.js", "/etc/passwd", "a b`c`"]) {
    expect(() => parsePluginList(bad), bad).toThrow(TypeError);
  }
});

test("the generated module imports each plugin and exports them as one list", () => {
  expect(renderPluginModule([])).toContain("export const plugins: readonly Plugin[] = [].flat();");
  const source = renderPluginModule(["@acme/mail", "./local.ts"]);
  expect(source).toContain('import plugin0 from "@acme/mail";');
  expect(source).toContain('import plugin1 from "./local.ts";');
  expect(source).toContain("= [plugin0, plugin1].flat();");
  expect(source.startsWith("// Generated")).toBe(true);
  expect(() => renderPluginModule(['x"; evil()'])).toThrow(TypeError);
});
