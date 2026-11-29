/**
 * Compile-time behaviour. The assertions that matter are the `@ts-expect-error` lines: each is a
 * wrong wiring that `tsgo` must refuse, and `pnpm typecheck` fails if one of them compiles.
 * The bodies also run, to show what the runtime does when the same mistake gets past the types.
 */
/* oxlint-disable vitest/expect-expect -- the assertions are the types */
import { expect, expectTypeOf, test } from "vitest";
import * as v from "valibot";
import { Labelled, text, type Label, type PurposesOf } from "../src/index.ts";
import { seal } from "../src/labelled.ts";
import { app, jobs, profileInput, stats, users } from "../example/src/app.ts";
import type { Draft } from "../example/src/draft.ts";
import type { ExamplePurpose } from "../example/src/manifest.ts";
import { compose, deliver, localeCounts, profile } from "../example/src/processors.ts";
import { openFlow } from "./support/setup.ts";

type EmailPurposes =
  | "example/account"
  | "example/newsletter"
  | "example/billing"
  | "example/security-alerts"
  | "example/product-updates"
  | "example/support"
  | "example/onboarding"
  | "example/password-reset"
  | "example/invoices"
  | "example/surveys";

const label: Label = {
  class: "personal",
  owner: "person",
  subjects: ["person:example/ada"],
  categories: ["contact.email"],
  purposes: [],
  sources: ["d1:users"],
  lineage: [],
};
const email = seal<string, EmailPurposes>("ada@example.test", label);
const locale = seal<string, ExamplePurpose>("de", label);
const billingOnly = seal<string, "example/billing">("ada@example.test", label);
const edition = seal<{ title: string }, "example/newsletter">({ title: "t" }, label);
const draft = seal<Draft, "example/newsletter">({ to: "a", locale: "de", subject: "s" }, label);
const invoice = app.processor({
  id: "test.invoice",
  purpose: "example/billing",
  input: { email: "contact.email" },
  run: (input: { email: string }) => input.email,
});

const { flow } = openFlow();
/** Type-checks `wiring` without running it: the values above exist only as types. */
function wiring(check: () => unknown): void {
  void check;
}

test("purposes are read from the manifest's literal types", () => {
  expectTypeOf<string>().not.toExtend<ExamplePurpose>();
  expectTypeOf<"example/partner-offers">().toExtend<ExamplePurpose>();
  wiring(async () => {
    const row = await flow.get(users, "ada");
    expectTypeOf(row!.email).toEqualTypeOf<Labelled<string, EmailPurposes>>();
    expectTypeOf(row!.locale).toEqualTypeOf<Labelled<string, ExamplePurpose>>();
    const body = await flow.body(profileInput, new Request("https://x.test"), { subject: "s" });
    expectTypeOf(body.email).toEqualTypeOf<Labelled<string, EmailPurposes>>();
    expectTypeOf(flow.receive(jobs, {})).toEqualTypeOf<Labelled<Draft, "example/newsletter">>();
    expectTypeOf(await flow.kvGet(stats, "k")).toEqualTypeOf<
      Labelled<Record<string, number>, "example/usage-stats"> | undefined
    >();
  });
});

test("an output may be used for the purposes all inputs had in common", () => {
  wiring(async () => {
    const own = await flow.run(profile, { email, locale });
    expectTypeOf<PurposesOf<NonNullable<typeof own>>>().toEqualTypeOf<EmailPurposes>();
    const composed = await flow.run(compose, { email, locale, edition });
    expectTypeOf(composed).toEqualTypeOf<Labelled<Draft, "example/newsletter"> | undefined>();
    const counts = await flow.run(localeCounts, { locales: [locale, locale] });
    expectTypeOf<PurposesOf<NonNullable<typeof counts>>>().toEqualTypeOf<ExamplePurpose>();
    // Async bodies: the output is the awaited value.
    expectTypeOf(await flow.run(deliver, { draft })).toEqualTypeOf<
      Labelled<number, "example/newsletter"> | undefined
    >();
  });
});

test("a value usable for more purposes stands in for one usable for fewer, never the reverse", () => {
  expectTypeOf(email).toExtend<Labelled<string, "example/billing">>();
  expectTypeOf(billingOnly).not.toExtend<Labelled<string, EmailPurposes>>();
  expectTypeOf(email).not.toExtend<Labelled<number, "example/billing">>();
});

test("wrong wiring: an input that may not be used for the processor's purpose", () => {
  wiring(() =>
    flow.run(compose, {
      // @ts-expect-error billingOnly does not permit example/newsletter
      email: billingOnly,
      locale,
      edition,
    }),
  );
  wiring(async () => {
    const own = await flow.run(invoice, { email: billingOnly });
    // The output of a billing-only chain cannot feed the newsletter either.
    // @ts-expect-error the common purposes are example/billing only
    await flow.run(compose, { email: own!, locale, edition });
  });
  // @ts-expect-error a list input checks every element's purposes
  wiring(() => flow.run(localeCounts, { locales: [billingOnly] }));
});

test("wrong wiring: raw values, missing inputs, wrong value types", () => {
  // @ts-expect-error a raw string is not a labelled value
  wiring(() => flow.run(profile, { email: "ada@example.test", locale }));
  // @ts-expect-error locale is missing
  wiring(() => flow.run(profile, { email }));
  // @ts-expect-error the draft is not a string
  wiring(() => flow.run(profile, { email: draft, locale }));
});

test("wrong definition: purposes, items, recipients and lowering come from the manifest", () => {
  const define = (make: () => unknown): void => expect(make).toThrow(/Processor/);
  define(() =>
    app.processor({
      id: "wrong.purpose",
      // @ts-expect-error the manifest has no such purpose
      purpose: "example/marketing",
      // @ts-expect-error and so it declares no items
      input: { email: "contact.email" },
      run: (input: { email: string }) => input.email,
    }));
  define(() =>
    app.processor({
      id: "wrong.item",
      purpose: "example/usage-stats",
      // @ts-expect-error example/usage-stats does not declare contact.email
      input: { email: "contact.email" },
      run: (input: { email: string }) => input.email,
    }));
  define(() =>
    app.processor({
      id: "wrong.recipient",
      purpose: "example/newsletter",
      input: { email: "contact.email" },
      // @ts-expect-error example/newsletter declares the recipient mailer only
      sink: "sms-gateway",
      run: (input: { email: string }) => input.email,
    }));
  define(() =>
    app.processor({
      id: "wrong.lowering",
      purpose: "example/usage-stats",
      input: { locales: "profile.locale" },
      // @ts-expect-error the manifest does not list wrong.lowering under lowering
      lowers: { to: "aggregate", reason: "none" },
      run: ({ locales }: { locales: string[] }) => locales.length,
    }));
  define(() =>
    app.processor({
      id: "stats.locales",
      purpose: "example/usage-stats",
      input: { locales: "profile.locale" },
      // @ts-expect-error the manifest lists stats.locales as lowering to aggregate
      lowers: { to: "public", reason: "none" },
      run: ({ locales }: { locales: string[] }) => locales.length,
    }));
});

test("wrong definition: a processor without a sink cannot fetch", () => {
  const sinkless = app.processor({
    id: "wrong.fetch",
    purpose: "example/account",
    input: { email: "contact.email" },
    // @ts-expect-error ctx.fetch is not callable: the processor declares no sink
    run: (input: { email: string }, ctx) => ctx.fetch(`https://mailer.test/?${input.email}`),
  });
  expect(sinkless.sink).toBeUndefined();
});

test("wrong wiring: sinks accept only what their declaration allows", () => {
  // @ts-expect-error the email is not a draft
  wiring(() => flow.send(jobs, email));
  // @ts-expect-error a billing-only draft does not permit the queue's purpose
  wiring(() => flow.send(jobs, billingOnly as unknown as Labelled<Draft, "example/billing">));
  // @ts-expect-error a newsletter draft may not be stored as usage statistics
  wiring(() => flow.kvPut(stats, "k", draft));
  // @ts-expect-error the column names ten purposes; this value permits one
  wiring(() => flow.insert(users, "ada", { email: billingOnly, locale }));
  // @ts-expect-error raw values cannot be written
  wiring(() => flow.insert(users, "ada", { email: "ada@example.test", locale }));
});

test("wrong definition: stores and columns come from the manifest", () => {
  expect(() =>
    // @ts-expect-error the manifest has no store d1:orders
    app.d1("d1:orders", { binding: "DB", table: "orders", columns: {} }),
  ).toThrow(/no store/);
  expect(() =>
    app.d1("d1:users", {
      binding: "DB",
      table: "users",
      // @ts-expect-error d1:users does not hold contact.phone
      columns: { phone: text("contact.phone") },
    }),
  ).toThrow(/no item/);
  // @ts-expect-error the manifest has no store queue:other
  expect(() => app.queue("queue:other", { binding: "JOBS", schema: v.string() })).toThrow(
    /no store/,
  );
});

test("the raw value is not reachable through the type either", () => {
  // @ts-expect-error there is no public value
  expect(email.value).toBeUndefined();
  wiring(() => {
    // @ts-expect-error a labelled string is not a string
    const plain: string = email;
    // @ts-expect-error labelled values are made by sources, not by application code
    return [plain, new Labelled("x", {})];
  });
});
