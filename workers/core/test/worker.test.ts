import {
  exportPublicJwk,
  generateEd25519KeyPair,
  hashCanonical,
  PROTOCOL_HEADER,
  signJwt,
  verifyWithJwks,
} from "@consentedge/schema";
import { env, exports } from "cloudflare:workers";
import { expect, test } from "vitest";
import { openStore } from "../src/store/index.ts";

test("runs in workerd", () => {
  expect(navigator.userAgent).toBe("Cloudflare-Workers");
});

test("the Worker answers with the protocol header", async () => {
  const response = await exports.default.fetch("https://core.example/");
  expect(response.status).toBe(200);
  expect(response.headers.get(PROTOCOL_HEADER)).toBe("0");
  expect(await response.json()).toEqual({ name: "consentedge-core", protocol: 0 });
});

test("the store reaches the local D1 database", async () => {
  expect(await openStore(env).ping()).toBe(true);
});

test("the schema package hashes with WebCrypto in workerd", async () => {
  expect(await hashCanonical({})).toBe(
    "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
  );
});

test("the schema package signs and verifies EdDSA in workerd", async () => {
  const pair = await generateEd25519KeyPair();
  const jwk = await exportPublicJwk(pair.publicKey);
  const exp = Math.floor(Date.now() / 1000) + 60;
  const token = await signJwt({ iss: "example", exp }, pair.privateKey, { kid: jwk.kid });
  const { claims } = await verifyWithJwks(token, { keys: [jwk] });
  expect(claims).toEqual({ iss: "example", exp });
});
