import { defineConfig } from "vitest/config";

// End-to-end tests: both Workers under `wrangler dev` in workerd with real local bindings, the
// real CLI as a process, and HTTP between them. They run in Node, one file after another, and
// the steps of a file build on each other.
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["*.test.ts"],
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 120_000,
    hookTimeout: 180_000,
    // A step that fails leaves the later ones without their starting point.
    bail: 1,
  },
});
