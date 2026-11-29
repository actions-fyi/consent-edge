import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vite";

/** The two dashboards. Each is built on its own, into its own directory, with its own base. */
const TREES = ["admin", "user"] as const;

/**
 * Builds one dashboard: `vite build --mode admin` or `--mode user`. The result goes to
 * `dist/client/<tree>`, which core serves under `/<tree>/` through its static-assets binding.
 */
export default defineConfig(({ mode }) => {
  const tree = TREES.find((name) => name === mode);
  if (!tree) throw new Error(`Build one dashboard: --mode ${TREES.join(" or --mode ")}`);
  return {
    root: `dashboard/${tree}`,
    base: `/${tree}/`,
    publicDir: false,
    // The options are given here because each build has its own root directory.
    plugins: [svelte({ configFile: false, compilerOptions: { runes: true } })],
    build: {
      outDir: `../../dist/client/${tree}`,
      emptyOutDir: true,
      target: "es2022",
      // Nothing is inlined into the page: the content security policy allows no inline script.
      modulePreload: { polyfill: false },
      assetsInlineLimit: 0,
      sourcemap: false,
    },
  };
});
