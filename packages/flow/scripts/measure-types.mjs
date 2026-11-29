/**
 * Flow prototype, "compile errors" and "tractability": measures what the flow types cost the compiler.
 *
 * 1. Compiles measure/errors/wrong-wiring.ts with tsgo and tsc and prints the errors.
 * 2. Generates projects of the same shape with and without the framework (K purposes, N call
 *    sites), and times `tsgo --noEmit` and `tsc --noEmit` on each.
 * 3. Opens the 30-purpose project in TypeScript's language service and times what an editor
 *    does: diagnostics after an edit, completions for a purpose, hover on a call.
 *
 * Run with `pnpm --filter @consentedge/flow measure:types`. Nothing here is a test.
 */
/* oxlint-disable no-console */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const generated = join(root, "measure/types/generated");
const require = createRequire(import.meta.url);
const RUNS = Number(process.env.RUNS ?? "5");
const bin = (name) => join(root, "node_modules/.bin", name);

/** A manifest of `count` purposes in the shape of the example's: one item all use, one a third use. */
function manifestSource(count) {
  const purposes = Array.from({ length: count }, (_, i) => {
    const email = i % 3 === 0 ? '"contact.email": ["collect", "store", "use"], ' : "";
    const recipients = i % 10 === 1 ? '"mailer"' : "";
    return `    { id: "example/purpose-${i}", class: "personal", owner: "person", instrument: "consent", optional: true, revision: 1, data: { ${email}"profile.locale": ["collect", "store", "use"], "own.item_${i}": ["store", "use"] }, recipients: [${recipients}] },`;
  });
  const ids = (filter) =>
    Array.from({ length: count }, (_, i) => i)
      .filter(filter)
      .map((i) => `"example/purpose-${i}"`)
      .join(", ");
  return `const constant = {
  v: 0,
  app: "example",
  commit: "4f1c2ab",
  purposes: [
${purposes.join("\n")}
  ],
  stores: [
    { id: "d1:users", subjectKey: "id", items: { "contact.email": [${ids((i) => i % 3 === 0)}], "profile.locale": [${ids(() => true)}] } },
  ],
  lowering: [],
} as const;
type Constant = typeof constant;
export interface AppManifest extends Constant {}
export const manifest: AppManifest = constant;
`;
}

const BODY = `{
    const greeting = locale.startsWith("de") ? "Neu" : "New";
    return greeting + ": " + String(locale.length);
  }`;

function withFramework(dir, purposes, sites) {
  const processors = Array.from(
    { length: purposes },
    (_, i) => `export const step${i} = app.processor({
  id: "step.one-${i}",
  purpose: "example/purpose-${i}",
  input: { locale: "profile.locale" },
  run({ locale }: { locale: string }): string ${BODY},
});
export const next${i} = app.processor({
  id: "step.two-${i}",
  purpose: "example/purpose-${i}",
  input: { text: "profile.locale", locale: "profile.locale" },
  run: ({ text, locale }: { text: string; locale: string }) => text.length + locale.length,
});`,
  );
  writeFileSync(join(dir, "manifest.ts"), manifestSource(purposes));
  writeFileSync(
    join(dir, "app.ts"),
    `import { defineFlow, text, type Flow } from "../../../../src/index.ts";
import { manifest, type AppManifest } from "./manifest.ts";

export const app = defineFlow(manifest, { recipients: { mailer: ["mailer.test"] } });
export type AppFlow = Flow<AppManifest>;
export const users = app.d1("d1:users", {
  binding: "DB",
  table: "users",
  columns: { email: text("contact.email"), locale: text("profile.locale") },
  subject: (key) => "person:example/" + String(key),
});
${processors.join("\n")}
`,
  );
  for (let file = 0; file * 100 < sites; file++) {
    const routes = Array.from({ length: Math.min(100, sites - file * 100) }, (_, n) => {
      const i = (file * 100 + n) % purposes;
      return `export async function route${n}(flow: AppFlow, id: string): Promise<number | undefined> {
  const user = await flow.get(users, id);
  if (!user) return undefined;
  const first = await flow.run(step${i}, { locale: user.locale });
  if (!first) return undefined;
  const second = await flow.run(next${i}, { text: first, locale: user.locale });
  return second?.label.lineage.length;
}`;
    });
    const names = [...new Set(routes.map((_, n) => (file * 100 + n) % purposes))];
    writeFileSync(
      join(dir, `routes-${file}.ts`),
      `import { users, ${names.map((i) => `step${i}, next${i}`).join(", ")}, type AppFlow } from "./app.ts";\n${routes.join("\n")}\n`,
    );
  }
}

function withoutFramework(dir, purposes, sites) {
  const functions = Array.from(
    { length: purposes },
    (_, i) => `export function step${i}({ locale }: { locale: string }): string ${BODY}
export const next${i} = ({ text, locale }: { text: string; locale: string }) => text.length + locale.length;`,
  );
  writeFileSync(
    join(dir, "app.ts"),
    `export async function getUser(env: Env, id: string): Promise<{ email: string; locale: string } | null> {
  return env.DB.prepare("SELECT email, locale FROM users WHERE id = ?1").bind(id).first<{ email: string; locale: string }>();
}
export async function entitled(env: Env, id: string, purpose: string): Promise<boolean> {
  return (await env.DB.prepare("SELECT 1 FROM grants WHERE subject = ?1 AND purpose = ?2").bind(id, purpose).first()) !== null;
}
${functions.join("\n")}
`,
  );
  for (let file = 0; file * 100 < sites; file++) {
    const routes = Array.from({ length: Math.min(100, sites - file * 100) }, (_, n) => {
      const i = (file * 100 + n) % purposes;
      return `export async function route${n}(env: Env, id: string): Promise<number | undefined> {
  const user = await getUser(env, id);
  if (!user) return undefined;
  if (!(await entitled(env, id, "example/purpose-${i}"))) return undefined;
  const first = step${i}({ locale: user.locale });
  const second = next${i}({ text: first, locale: user.locale });
  return second;
}`;
    });
    const names = [...new Set(routes.map((_, n) => (file * 100 + n) % purposes))];
    writeFileSync(
      join(dir, `routes-${file}.ts`),
      `import { entitled, getUser, ${names.map((i) => `step${i}, next${i}`).join(", ")} } from "./app.ts";\n${routes.join("\n")}\n`,
    );
  }
}

function project(name, write, purposes, sites) {
  const dir = join(generated, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      extends: "../../../../../../tsconfig.base.json",
      compilerOptions: { types: ["../../../../example/worker-configuration.d.ts"] },
      include: ["*.ts"],
    }),
  );
  write(dir, purposes, sites);
  return dir;
}

function median(values) {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
}

/** Runs a compiler RUNS times; returns median wall time and the diagnostics of the last run. */
function time(compiler, dir) {
  const walls = [];
  let output = "";
  for (let run = 0; run < RUNS; run++) {
    const started = process.hrtime.bigint();
    const result = spawnSync(bin(compiler), ["--noEmit", "-p", dir, "--extendedDiagnostics"], {
      encoding: "utf8",
    });
    walls.push(Number(process.hrtime.bigint() - started) / 1e6);
    if (result.status !== 0) throw new Error(`${compiler} failed in ${dir}:\n${result.stdout}`);
    output = result.stdout;
  }
  const field = (label) => new RegExp(`^${label}:\\s+([\\d.]+)`, "m").exec(output)?.[1] ?? "?";
  return {
    wall: median(walls),
    check: field("Check time"),
    types: field("Types"),
    instantiations: field("Instantiations"),
    memory: field("Memory used"),
  };
}

function errors() {
  console.log("## Errors of measure/errors/wrong-wiring.ts\n");
  for (const compiler of ["tsgo", "tsc"]) {
    const result = spawnSync(
      bin(compiler),
      ["--noEmit", "-p", join(root, "measure/errors"), "--pretty", "false"],
      { encoding: "utf8" },
    );
    console.log(`### ${compiler}\n\n${result.stdout.trim()}\n`);
  }
}

function timings() {
  rmSync(generated, { recursive: true, force: true });
  const matrix = [];
  for (const sites of [300, 3000]) {
    matrix.push([`plain-${sites}`, withoutFramework, 30, sites]);
    for (const purposes of [3, 30, 100]) {
      matrix.push([`flow-${purposes}p-${sites}`, withFramework, purposes, sites]);
    }
  }
  console.log(
    `## Check time (median wall time of ${RUNS} runs; check time and counts from --extendedDiagnostics)\n`,
  );
  console.log(
    "| Project | Purposes | Routes (two calls each) | tsgo wall | tsgo check | tsc wall | tsc check | tsc types | tsc instantiations | tsc memory |",
  );
  console.log("|---|---|---|---|---|---|---|---|---|---|");
  for (const [name, write, purposes, sites] of matrix) {
    const dir = project(name, write, purposes, sites);
    const tsgo = time("tsgo", dir);
    const tsc = time("tsc", dir);
    const kind = write === withFramework ? "flow" : "plain";
    console.log(
      `| ${kind} | ${kind === "flow" ? purposes : "-"} | ${sites} | ${tsgo.wall.toFixed(0)} ms | ${tsgo.check}s | ${tsc.wall.toFixed(0)} ms | ${tsc.check}s | ${tsc.types} | ${tsc.instantiations} | ${tsc.memory}K |`,
    );
  }
  console.log("");
}

function timed(run) {
  const started = performance.now();
  const result = run();
  return [performance.now() - started, result];
}

/** What an editor does, through TypeScript's language service, on the 30-purpose project. */
function editor(name, flow) {
  const ts = require("typescript");
  const dir = join(generated, name);
  const parsed = ts.getParsedCommandLineOfConfigFile(
    join(dir, "tsconfig.json"),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
      },
    },
  );
  const versions = new Map();
  const overlay = new Map();
  const host = {
    getScriptFileNames: () => parsed.fileNames,
    getScriptVersion: (file) => String(versions.get(file) ?? 0),
    getScriptSnapshot: (file) => {
      const content = overlay.get(file) ?? ts.sys.readFile(file);
      return content === undefined ? undefined : ts.ScriptSnapshot.fromString(content);
    },
    getCurrentDirectory: () => dir,
    getCompilationSettings: () => parsed.options,
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  };
  const service = ts.createLanguageService(host, ts.createDocumentRegistry());
  const routes = join(dir, "routes-0.ts");
  const app = join(dir, "app.ts");
  const edit = (file, change) => {
    overlay.set(file, change(overlay.get(file) ?? readFileSync(file, "utf8")));
    versions.set(file, (versions.get(file) ?? 0) + 1);
  };

  console.log(`## Editor: TypeScript language service on ${name} (300 routes, 600 calls)\n`);
  const [cold, diagnostics] = timed(() => service.getSemanticDiagnostics(routes));
  console.log(
    `- first semantic diagnostics of routes-0.ts (cold, loads everything): ${cold.toFixed(0)} ms, ${diagnostics.length} errors`,
  );

  const after = [];
  for (let i = 0; i < 7; i++) {
    edit(routes, (text) => `${text}\nexport const edit${i} = ${i};`);
    after.push(timed(() => service.getSemanticDiagnostics(routes))[0]);
  }
  console.log(
    `- semantic diagnostics of routes-0.ts (100 routes, 200 calls) after an edit: median ${median(after).toFixed(0)} ms`,
  );

  const afterApp = [];
  for (let i = 0; i < 7; i++) {
    edit(app, (text) => `${text}\nexport const edit${i} = ${i};`);
    afterApp.push(timed(() => service.getSemanticDiagnostics(routes))[0]);
  }
  console.log(
    `- the same after an edit to app.ts (the 60 definitions): median ${median(afterApp).toFixed(0)} ms`,
  );
  if (!flow) return console.log("");

  const source = overlay.get(app);
  const purposeAt = source.indexOf('purpose: "example/purpose-7"') + 'purpose: "'.length;
  const completions = [];
  let entries = 0;
  for (let i = 0; i < 7; i++) {
    edit(app, (text) => `${text} `);
    const [elapsed, list] = timed(() => service.getCompletionsAtPosition(app, purposeAt, {}));
    completions.push(elapsed);
    entries = list?.entries.length ?? 0;
  }
  console.log(
    `- completions inside \`purpose: "…"\` of a processor, after an edit: median ${median(completions).toFixed(0)} ms, ${entries} entries`,
  );

  const routeSource = overlay.get(routes);
  const runAt = routeSource.indexOf("flow.run(step7") + "flow.".length;
  const hovers = [];
  let hover = "";
  for (let i = 0; i < 7; i++) {
    edit(routes, (text) => `${text} `);
    const [elapsed, info] = timed(() => service.getQuickInfoAtPosition(routes, runAt));
    hovers.push(elapsed);
    hover = ts.displayPartsToString(info?.displayParts ?? []);
  }
  console.log(
    `- hover on a \`flow.run\` call, after an edit: median ${median(hovers).toFixed(0)} ms, ${hover.length} characters of type text`,
  );
  console.log(`\nHover text, first 600 characters:\n\n${hover.slice(0, 600)}\n`);
}

console.log(`tsgo ${execFileSync(bin("tsgo"), ["--version"], { encoding: "utf8" }).trim()}`);
console.log(`tsc ${execFileSync(bin("tsc"), ["--version"], { encoding: "utf8" }).trim()}`);
console.log(`node ${process.version}\n`);
errors();
timings();
editor("plain-300", false);
editor("flow-30p-300", true);
