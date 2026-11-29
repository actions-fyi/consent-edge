#!/usr/bin/env node
// Runs the compiled CLI when the package was built for publishing, else the TypeScript source
// (inside the monorepo, where Node strips the types itself).
import { existsSync } from "node:fs";

const compiled = new URL("../dist/main.js", import.meta.url);
await import(
  existsSync(compiled) ? compiled.href : new URL("../src/main.ts", import.meta.url).href
);
