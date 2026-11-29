/**
 * Wrong wirings, on purpose. This file does not compile and is not part of the package's
 * typecheck: `pnpm --filter @consentedge/flow measure:types` compiles it with `tsgo` and `tsc`
 * to capture the error text that FINDINGS.md quotes.
 */
import { text, type Labelled } from "../../src/index.ts";
import { app, jobs, stats, users } from "../../example/src/app.ts";
import type { Draft, Edition } from "../../example/src/draft.ts";
import type { ExamplePurpose } from "../../example/src/manifest.ts";
import type { ExampleFlow } from "../../example/src/open.ts";
import { compose } from "../../example/src/processors.ts";

declare const flow: ExampleFlow;
declare const edition: Labelled<Edition, "example/newsletter">;
declare const allButNewsletter: Labelled<string, Exclude<ExamplePurpose, "example/newsletter">>;

/** 1. A column that permits ten purposes, none of them the processor's. */
export const audit = app.processor({
  id: "audit.record",
  purpose: "example/audit-log",
  input: { email: "profile.locale" },
  run: ({ email }: { email: string }) => email.length,
});
export async function one(): Promise<unknown> {
  const user = await flow.get(users, "ada");
  return flow.run(audit, { email: user!.email });
}

/** 2. A value that permits 29 of the 30 purposes, but not the processor's. */
export async function two(): Promise<unknown> {
  const user = await flow.get(users, "ada");
  return flow.run(compose, { email: user!.email, locale: allButNewsletter, edition });
}

/** 3. Second step of a chain: the first step's output permits less than the second needs. */
export const invoice = app.processor({
  id: "billing.invoice",
  purpose: "example/billing",
  input: { email: "contact.email", counts: "profile.locale" },
  run: (input: { email: string; counts: Record<string, number> }) => input.email,
});
export async function three(): Promise<unknown> {
  const user = await flow.get(users, "ada");
  const counts = await flow.kvGet(stats, "locales");
  return flow.run(invoice, { email: user!.email, counts: counts! });
}

/** 4. A sink: the queue carries drafts for example/newsletter. */
export async function four(draft: Labelled<Draft, "example/billing">): Promise<void> {
  await flow.send(jobs, draft);
}

/** 5. A D1 write with a value that permits fewer purposes than the column names. */
export async function five(email: Labelled<string, "example/newsletter">): Promise<void> {
  const user = await flow.get(users, "ada");
  await flow.insert(users, "ada", { email, locale: user!.locale });
}

/** 6. A definition: an item the purpose does not declare. */
export const six = app.processor({
  id: "stats.emails",
  purpose: "example/usage-stats",
  input: { email: "contact.email" },
  run: ({ email }: { email: string }) => email.length,
});

/** 7. A definition: a recipient the purpose does not declare. */
export const seven = app.processor({
  id: "newsletter.text",
  purpose: "example/newsletter",
  input: { email: "contact.email" },
  sink: "sms-gateway",
  run: ({ email }: { email: string }, ctx) => ctx.fetch(`https://sms.test/${email.length}`),
});

/** 8. A definition: lowering without being listed in the manifest. */
export const eight = app.processor({
  id: "stats.unlisted",
  purpose: "example/usage-stats",
  input: { locales: "profile.locale" },
  lowers: { to: "aggregate", reason: "A count" },
  run: ({ locales }: { locales: string[] }) => locales.length,
});

/** 9. A definition: fetch without a sink. */
export const nine = app.processor({
  id: "account.leak",
  purpose: "example/account",
  input: { email: "contact.email" },
  run: ({ email }: { email: string }, ctx) => ctx.fetch(`https://mailer.test/${email}`),
});

/** 10. A raw value where a labelled one is required. */
export async function ten(): Promise<unknown> {
  const user = await flow.get(users, "ada");
  return flow.run(compose, { email: "ada@example.test", locale: user!.locale, edition });
}

/** 11. A definition: a purpose the manifest does not have. */
export const eleven = app.processor({
  id: "marketing.send",
  purpose: "example/marketing",
  input: {},
  run: () => 1,
});

/** 12. A store the manifest does not have, and a column item the store does not hold. */
export const orders = app.d1("d1:orders", { binding: "DB", table: "orders", columns: {} });
export const phones = app.d1("d1:users", {
  binding: "DB",
  table: "users",
  columns: { phone: text("contact.phone") },
});
