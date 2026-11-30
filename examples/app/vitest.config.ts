import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { transform } from "esbuild";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

/**
 * Standard decorators are syntax no runtime parses yet. Wrangler's bundler (esbuild) lowers them
 * when the app is deployed; Vite's own transform does not. This plugin lets esbuild lower the
 * files that use them, so the tests run the code a deployed Worker would.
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

// Keys for the tests, made fresh for every run so that none is ever committed.
async function privateJwk(): Promise<JsonWebKey> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  return (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
}
// Wrangler reads secrets from the process environment.
process.env["SIGNING_KEY"] = JSON.stringify(await privateJwk());
const gateKey = { ...(await privateJwk()), kid: "gate-test" };

// Tests run inside workerd against the real local D1 database. No fakes for bindings.
export default defineConfig({
  plugins: [
    standardDecorators(),
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          // The middleware of the tests: its public key for the app, its private key for the
          // tests, which sign consent headers as the middleware does.
          GATE_KEYS: JSON.stringify({
            keys: [
              {
                kty: "OKP",
                crv: "Ed25519",
                x: gateKey.x,
                kid: gateKey.kid,
                alg: "EdDSA",
                use: "sig",
              },
            ],
          }),
          TEST_GATE_KEY: JSON.stringify(gateKey),
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
        // There is no core in these tests: every outbound request fails, as it does while core
        // is unreachable. The flows with the real core are the end-to-end tests in e2e/.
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
