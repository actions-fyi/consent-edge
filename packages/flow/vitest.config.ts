import { defineConfig } from "vitest/config";
import { flowTestPlugin } from "./vitest.shared.ts";

export default defineConfig({
  plugins: [flowTestPlugin()],
  test: {
    include: ["test/**/*.test.ts"],
  },
});
