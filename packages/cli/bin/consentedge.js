#!/usr/bin/env node
// Runs the TypeScript source. Node 22.18 and later strip the types themselves.
await import(new URL("../src/main.ts", import.meta.url).href);
