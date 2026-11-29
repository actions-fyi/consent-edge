/**
 * Flow prototype, "runtime cost": what the framework adds, against a D1 query, measured in workerd
 * with the real local D1. Run with `pnpm --filter @consentedge/flow bench`.
 *
 * Two kinds of numbers:
 *
 * - wall time of operations that do I/O (a D1 read with and without labelling, the whole route
 *   plain and converted), as the mean over blocks of 100 calls;
 * - CPU time of the framework's own steps, which do no I/O, measured over many iterations.
 *
 * The queue's consumer is switched off for the benchmark (bench/wrangler.jsonc), so that
 * deliveries do not run while the route is being timed.
 */
/* oxlint-disable no-console, unicorn/consistent-function-scoping */
import { env } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";
import { join } from "../src/index.ts";
import { wrap } from "../src/envelope.ts";
import { reveal } from "../src/labelled.ts";
import { app, edition, jobs, users } from "../example/src/app.ts";
import { EDITION_URL, userSubject } from "../example/src/draft.ts";
import { newsletter } from "../example/src/newsletter.ts";
import { withFlow } from "../example/src/open.ts";
import { plainNewsletter } from "../example/src/plain.ts";
import { compose, localeCounts, profile } from "../example/src/processors.ts";
import { ensureSchema } from "../example/src/schema.ts";

const ROUNDS = Number((env as unknown as { BENCH_ROUNDS?: string }).BENCH_ROUNDS ?? "2000");
const USERS = 1000;

const BLOCK = 100;

/** Median, fastest and slowest block, as microseconds per call. */
function summary(blocks: number[]): string {
  const sorted = blocks.toSorted((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  return `median ${median.toFixed(0)} µs per call (fastest block ${sorted[0]!.toFixed(0)}, slowest ${sorted.at(-1)!.toFixed(0)}; ${sorted.length} blocks of ${BLOCK})`;
}

/**
 * The clock in workerd has a resolution of one millisecond, so single calls cannot be timed.
 * Each variant runs in blocks of 100 sequential calls; the blocks of the variants alternate, so
 * that drift in the machine's load hits them alike. A block's result is its mean per call.
 */
async function compare(
  variants: Record<string, (i: number) => Promise<unknown>>,
  rounds = ROUNDS,
): Promise<Record<string, number[]>> {
  const results: Record<string, number[]> = {};
  for (const [name, run] of Object.entries(variants)) {
    results[name] = [];
    for (let i = 0; i < 30; i++) await run(i);
  }
  for (let block = 0; block < rounds / BLOCK; block++) {
    for (const [name, run] of Object.entries(variants)) {
      const started = performance.now();
      for (let i = 0; i < BLOCK; i++) await run(block * BLOCK + i);
      results[name]!.push(((performance.now() - started) * 1000) / BLOCK);
    }
  }
  return results;
}

function report(results: Record<string, number[]>): void {
  const width = Math.max(...Object.keys(results).map((name) => name.length));
  for (const [name, blocks] of Object.entries(results)) {
    console.log(`${name.padEnd(width)}  ${summary(blocks)}`);
  }
}

/** Microseconds per call of a step without I/O: seven runs of at least 150 ms each. */
async function cpu(run: (i: number) => unknown): Promise<string> {
  let loop = 1000;
  for (;;) {
    const started = performance.now();
    for (let i = 0; i < loop; i++) await run(i);
    if (performance.now() - started >= 150) break;
    loop *= 4;
  }
  const runs: number[] = [];
  for (let r = 0; r < 7; r++) {
    const started = performance.now();
    for (let i = 0; i < loop; i++) await run(i);
    runs.push(((performance.now() - started) * 1000) / loop);
  }
  runs.sort((a, b) => a - b);
  return `${runs[3]!.toFixed(2)} µs per call (min ${runs[0]!.toFixed(2)}, max ${runs[6]!.toFixed(2)}; 7 runs of ${loop} calls)`;
}

const id = (i: number): string => `user-${i % USERS}`;
const SELECT = "SELECT email, locale FROM users WHERE id = ?1 LIMIT 1";

beforeAll(async () => {
  await env.DB.batch(
    ["users", "grants", "lineage"].map((t) => env.DB.prepare(`DROP TABLE IF EXISTS ${t}`)),
  );
  await ensureSchema(env.DB);
  const user = env.DB.prepare("INSERT INTO users (id, email, locale) VALUES (?1, ?2, ?3)");
  const grant = env.DB.prepare("INSERT INTO grants (subject, purpose) VALUES (?1, ?2)");
  for (let start = 0; start < USERS; start += 100) {
    const batch = Array.from({ length: 100 }, (_, n) => start + n);
    await env.DB.batch(
      batch.flatMap((n) => [
        user.bind(`user-${n}`, `user-${n}@example.test`, n % 3 === 0 ? "de-DE" : "en"),
        grant.bind(userSubject(`user-${n}`), "example/newsletter"),
        grant.bind(userSubject(`user-${n}`), "example/account"),
      ]),
    );
  }
});

test("the clock in workerd advances without I/O (otherwise the CPU numbers mean nothing)", () => {
  const started = performance.now();
  let spin = 0;
  for (let i = 0; i < 5_000_000; i++) spin += i % 7;
  const elapsed = performance.now() - started;
  console.log(`clock check: 5,000,000 additions took ${elapsed.toFixed(2)} ms (${spin})`);
  expect(elapsed).toBeGreaterThan(0);
});

test("a D1 read, raw and through the facade", async () => {
  const flow = app.open(env, { entitled: () => true });
  report(
    await compare({
      "D1 point read, raw binding": (i) => env.DB.prepare(SELECT).bind(id(i)).first(),
      "D1 point read, through the facade (two labelled columns)": (i) => flow.get(users, id(i)),
    }),
  );
  report(
    await compare(
      {
        "D1 read of 1000 rows, raw binding": () =>
          env.DB.prepare("SELECT email, locale, id FROM users LIMIT 1000").all(),
        "D1 read of 1000 rows, through the facade (2000 labelled values)": () =>
          flow.all(users, 1000),
      },
      500,
    ),
  );
  expect(ROUNDS).toBeGreaterThan(0);
});

test("the framework's own steps, without I/O", async () => {
  const flow = app.open(env, { entitled: () => true });
  const user = (await flow.get(users, "user-1"))!;
  const current = await flow.fetchFrom(edition, EDITION_URL);
  const draft = (await flow.run(compose, { ...user, edition: current }))!;
  const envelope = JSON.parse(JSON.stringify(wrap(draft))) as unknown;
  const labels = [user.email.label, user.locale.label, current.label];
  const plainCompose = (email: string, locale: string, title: string) => ({
    to: email,
    locale,
    subject: `${locale.startsWith("de") ? "Neu" : "New"}: ${title}`,
  });
  const rawEmail = reveal(user.email);
  const rawLocale = reveal(user.locale);

  console.log(
    `plain function call (baseline):          ${await cpu(() => plainCompose(rawEmail, rawLocale, "Issue 42"))}`,
  );
  console.log(`join of three labels:                    ${await cpu(() => join(labels))}`);
  console.log(
    `flow.run, two inputs (account.profile):  ${await cpu(() => flow.run(profile, user))}`,
  );
  console.log(
    `flow.run, three inputs (compose):        ${await cpu(() => flow.run(compose, { ...user, edition: current }))}`,
  );
  console.log(
    `envelope: wrap + JSON.stringify:         ${await cpu(() => JSON.stringify(wrap(draft)))}`,
  );
  console.log(
    `envelope: validate + restore (receive):  ${await cpu(() => flow.receive(jobs, envelope))}`,
  );
  const fresh = (): ReturnType<typeof app.open> => app.open(env, { entitled: () => true });
  console.log(`opening a facade:                        ${await cpu(() => fresh())}`);
  console.log(
    `flow.run on a fresh facade (no memo):    ${await cpu(() => fresh().run(profile, user))}`,
  );
  expect(draft.label.lineage).toEqual(["newsletter.compose"]);
});

test("a list of 1000 rows through a lowering processor", async () => {
  const flow = app.open(env, { entitled: () => true });
  const rows = await flow.all(users, 1000);
  const locales = rows.map((row) => row.locale);
  console.log(
    `1000 labelled records into one processor (1000 entitlement lookups, one join): ${await cpu(() => app.open(env, { entitled: () => true }).run(localeCounts, { locales }))}`,
  );
  expect(rows).toHaveLength(1000);
});

test("the whole route, plain and converted", async () => {
  const entitled = async (subject: string, purpose: string): Promise<boolean> =>
    (await env.DB.prepare("SELECT 1 FROM grants WHERE subject = ?1 AND purpose = ?2 LIMIT 1")
      .bind(subject, purpose)
      .first()) !== null;
  report(
    await compare(
      {
        "POST newsletter, plain": (i) => plainNewsletter(env, id(i)),
        "POST newsletter, converted, lineage discarded": (i) =>
          newsletter(app.open(env, { entitled }), id(i)),
        "POST newsletter, converted, lineage stored in D1": (i) =>
          withFlow(env, (flow) => newsletter(flow, id(i))),
      },
      Math.min(ROUNDS, 1000),
    ),
  );
  expect(typeof plainNewsletter).toBe("function");
});
