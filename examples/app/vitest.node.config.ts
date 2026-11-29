import { defineConfig } from "vitest/config";

// Checks that need the file system and the CLI: they run in Node, not in workerd.
export default defineConfig({
  test: {
    include: ["test-node/**/*.test.ts"],
  },
});
