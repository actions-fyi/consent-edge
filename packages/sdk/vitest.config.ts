import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { transform } from "esbuild";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

/**
 * Standard decorators are syntax no runtime parses yet. Wrangler's bundler (esbuild) lowers them
 * when an app is deployed; Vite's own transform does not. This plugin lets esbuild lower the
 * files that use them, so the tests run the same code a deployed Worker would.
 */
function standardDecorators(): Plugin {
  return {
    name: "consentedge:standard-decorators",
    enforce: "pre",
    async transform(code, id) {
      if (!id.endsWith(".ts") || !/^\s*@[A-Za-z_$]/m.test(code)) return null;
      const result = await transform(code, {
        loader: "ts",
        target: "es2022",
        sourcemap: true,
        sourcefile: id,
      });
      return { code: result.code, map: result.map };
    },
  };
}

// Tests run inside workerd against real local bindings: D1, KV, R2 and a queue. No fakes.
export default defineConfig({
  plugins: [standardDecorators(), cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
  test: {
    include: ["test/**/*.test.ts"],
  },
});
