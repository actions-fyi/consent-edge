#!/usr/bin/env node
// Prints a fresh Ed25519 signing key for the app as a JWK, the value of the secret
// APP_SIGNING_KEY:
//
//   node scripts/generate-key.mjs > key.json
//   wrangler secret put APP_SIGNING_KEY < key.json && rm key.json
//
// For `wrangler dev`, put it into .dev.vars instead:  APP_SIGNING_KEY='<the JSON>'
// The key is a secret. The app publishes the public half itself; nothing else needs it.
/* oxlint-disable no-console */
const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
console.log(JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey)));
