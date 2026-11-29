import { defineConfig } from "vitest/config";
import { coreTestPlugin } from "./vitest.shared.ts";

// Measurements, not tests: `pnpm --filter @consentedge/core bench`. Kept out of `pnpm test`
// because loading 100,000 subjects takes minutes. BENCH_SUBJECTS sets how many (default 100000).
export default defineConfig({
  plugins: [coreTestPlugin({ BENCH_SUBJECTS: process.env["BENCH_SUBJECTS"] ?? "100000" })],
  test: {
    include: ["bench/**/*.bench.ts"],
    testTimeout: 1_800_000,
    hookTimeout: 1_800_000,
    silent: false,
  },
});
