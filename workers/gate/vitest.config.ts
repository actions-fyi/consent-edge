import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { build } from "esbuild";
import { defineConfig } from "vitest/config";

const root = import.meta.dirname;
const out = join(root, "node_modules/.cache/gate-test");
mkdirSync(out, { recursive: true });

// The Workers around the middleware: the double of core, the test origin, and the router that
// plays the network between them. They are bundled here and run in workerd beside the
// middleware, as Workers of the same local runtime.
await build({
  entryPoints: ["core-double", "origin", "router"].map((name) =>
    join(root, "test/workers", `${name}.ts`),
  ),
  bundle: true,
  format: "esm",
  target: "es2024",
  outdir: out,
  logLevel: "silent",
});

// Keys for the tests, made fresh for every run so that none is ever committed.
async function ed25519Jwk(): Promise<JsonWebKey> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  return (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
}
const gateKey = await ed25519Jwk();
const retiredKey = await ed25519Jwk();
const appKey = await ed25519Jwk();
const publicJwk = (jwk: JsonWebKey, kid: string) => ({
  kty: "OKP",
  crv: "Ed25519",
  x: jwk.x,
  kid,
  alg: "EdDSA",
  use: "sig",
});

// Wrangler reads secrets from the process environment.
process.env["SIGNING_KEY"] = JSON.stringify({ ...gateKey, kid: "gate-current" });

const compatibilityDate = "2026-11-01";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          APP: "example",
          CORE_URL: "https://core.test",
          ORIGIN: "https://origin.test",
          RETIRED_PUBLIC_KEYS: JSON.stringify({ keys: [publicJwk(retiredKey, "gate-retired")] }),
          // For tests that sign as the retired key would have.
          TEST_RETIRED_KEY: JSON.stringify({ ...retiredKey, kid: "gate-retired" }),
          TEST_APP_KEY: JSON.stringify(appKey),
        },
        // Every outbound request of the middleware goes to the router Worker.
        outboundService: "router",
        // Deliver the outbox at once instead of after the seconds a batch may wait. After one
        // retry, which the consumer asks for without a delay, a message goes to the dead-letter
        // queue, which the middleware consumes too. A deployment retries twenty times.
        queueConsumers: {
          "consentedge-gate-outbox": {
            maxBatchSize: 100,
            maxBatchTimeout: 0,
            maxRetries: 1,
            retryDelay: 0,
            deadLetterQueue: "consentedge-gate-outbox-dlq",
          },
          "consentedge-gate-outbox-dlq": {
            maxBatchSize: 100,
            maxBatchTimeout: 0,
            maxRetries: 3,
            retryDelay: 0,
          },
        },
        workers: [
          {
            name: "router",
            modules: true,
            scriptPath: join(out, "router.js"),
            compatibilityDate,
            serviceBindings: { CORE: "core-double", ORIGIN: "origin" },
          },
          {
            name: "core-double",
            modules: true,
            scriptPath: join(out, "core-double.js"),
            compatibilityDate,
            bindings: {
              CORE_ORIGIN: "https://core.test",
              GATE_JWKS: JSON.stringify({
                keys: [publicJwk(gateKey, "gate-current"), publicJwk(retiredKey, "gate-retired")],
              }),
            },
          },
          {
            name: "origin",
            modules: true,
            scriptPath: join(out, "origin.js"),
            compatibilityDate,
            bindings: { APP: "example", APP_KEY: JSON.stringify(appKey) },
          },
        ],
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    // The doubles are shared by all files of a run.
    fileParallelism: false,
  },
});
