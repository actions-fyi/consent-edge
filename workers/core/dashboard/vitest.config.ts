import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vitest/config";

/**
 * Tests of the dashboards' own logic and components. They run in Node, apart from the Worker's
 * tests (which run in workerd): components are rendered to HTML on the server side, so no browser
 * is needed here. The browser is covered by the end-to-end tests.
 */
export default defineConfig({
  root: import.meta.dirname,
  plugins: [svelte({ configFile: false, compilerOptions: { runes: true } })],
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
