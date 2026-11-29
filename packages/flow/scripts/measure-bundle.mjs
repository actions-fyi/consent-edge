/**
 * Flow prototype, "bundle size": bundles the framework's entry points and the example Worker with
 * esbuild (the bundler Wrangler uses), minified, and reports raw and gzipped sizes. Then asks
 * Wrangler itself with `deploy --dry-run` as a cross-check.
 *
 * Run with `pnpm --filter @consentedge/flow measure:bundle`.
 */
/* oxlint-disable no-console */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "measure/bundle/out");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const kb = (bytes) => `${(bytes / 1024).toFixed(2)} kB`;

async function bundle(name, entry, external = []) {
  const outfile = join(out, `${name}.js`);
  const result = await build({
    entryPoints: [join(root, entry)],
    outfile,
    bundle: true,
    minify: true,
    format: "esm",
    target: "es2024",
    platform: "neutral",
    conditions: ["workerd", "worker", "browser"],
    mainFields: ["module", "main"],
    external: ["cloudflare:*", ...external],
    metafile: true,
    logLevel: "silent",
  });
  const code = readFileSync(outfile);
  const inputs = Object.entries(result.metafile.outputs)[0][1].inputs;
  const share = (test) =>
    Object.entries(inputs)
      .filter(([path]) => test(path))
      .reduce((sum, [, input]) => sum + input.bytesInOutput, 0);
  return {
    name,
    raw: code.byteLength,
    gzip: gzipSync(code, { level: 9 }).byteLength,
    flow: share((path) => path.includes("packages/flow/src/") || path.startsWith("src/")),
    schema: share((path) => path.includes("schema/src/")),
    valibot: share((path) => path.includes("node_modules") && path.includes("valibot")),
    example: share((path) => path.includes("example/src/") || path.includes("measure/bundle/")),
  };
}

const rows = [
  await bundle("labels-only", "measure/bundle/labels.ts"),
  await bundle("read-as-used", "measure/bundle/read-used.ts"),
  await bundle("read-everything", "measure/bundle/read.ts"),
  await bundle("full-everything", "measure/bundle/full.ts"),
  await bundle("full-without-valibot", "measure/bundle/full.ts", ["valibot"]),
  await bundle("manifest-constant", "measure/bundle/manifest-only.ts"),
  await bundle("worker-plain-routes-only", "measure/bundle/plain-worker.ts"),
  await bundle("worker-example", "example/src/index.ts"),
];

console.log(
  "| Bundle | Minified | Gzipped | of which flow | schema package | valibot | example and manifest |",
);
console.log("|---|---|---|---|---|---|---|");
for (const row of rows) {
  console.log(
    `| ${row.name} | ${kb(row.raw)} | ${kb(row.gzip)} | ${kb(row.flow)} | ${kb(row.schema)} | ${kb(row.valibot)} | ${kb(row.example)} |`,
  );
}

const wrangler = spawnSync(
  join(root, "node_modules/.bin/wrangler"),
  [
    "deploy",
    "--dry-run",
    "--minify",
    "--config",
    "example/wrangler.jsonc",
    "--outdir",
    join(out, "wrangler"),
  ],
  { cwd: root, encoding: "utf8" },
);
const total = /Total Upload: .*/.exec(wrangler.stdout)?.[0];
console.log(
  `\nwrangler deploy --dry-run --minify (example Worker): ${total ?? `failed\n${wrangler.stdout}${wrangler.stderr}`}`,
);
