import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The app's signing key for the tests, made fresh for every run so that none is ever committed.
// Wrangler reads secrets from the process environment.
const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
  "sign",
  "verify",
])) as CryptoKeyPair;
process.env["APP_SIGNING_KEY"] = JSON.stringify(
  await crypto.subtle.exportKey("jwk", pair.privateKey),
);

// Tests run inside workerd against the real local D1 database. No fakes for bindings.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // There is no core in these tests: every outbound request fails, as it does while core
        // is unreachable. The flows with a real core are the end-to-end tests in e2e/.
        outboundService: () => {
          throw new Error("No network in this test");
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
  },
});
