import { defineConfig } from "vitest/config";
import { flowTestPlugin } from "./vitest.shared.ts";

// Measurements, not tests: `pnpm --filter @consentedge/flow bench`. The numbers are printed.
export default defineConfig({
  plugins: [
    flowTestPlugin(
      { BENCH_ROUNDS: process.env["BENCH_ROUNDS"] ?? "2000" },
      // The same Worker without its queue consumer: what the benchmark enqueues stays queued.
      "./bench/wrangler.jsonc",
    ),
  ],
  test: {
    include: ["bench/**/*.bench.ts"],
    testTimeout: 600_000,
    hookTimeout: 600_000,
    silent: false,
  },
});
