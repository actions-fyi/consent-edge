import type { D1Migration } from "@cloudflare/vitest-plugin";

declare global {
  namespace Cloudflare {
    interface Env {
      /** The private key of the tests' middleware (see vitest.config.ts). */
      TEST_GATE_KEY: string;
      /** The app's migrations, read by vitest.config.ts. */
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
