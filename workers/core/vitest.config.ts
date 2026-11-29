import { defineConfig } from "vitest/config";
import { coreTestPlugin } from "./vitest.shared.ts";

export default defineConfig({
  plugins: [coreTestPlugin()],
  test: {
    include: ["test/**/*.test.ts"],
  },
});
