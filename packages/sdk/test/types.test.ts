/**
 * Type-level tests: wrong wiring must not compile. Every `@ts-expect-error` below fails the type
 * check if the line under it starts to compile. Nothing here runs: the functions are only
 * checked.
 */
import { expect, test } from "vitest";
import * as v from "valibot";
import {
  combine,
  consentTo,
  consentToFeature,
  declaration,
  field,
  isRefused,
  kv,
  label,
  queue,
  r2,
  readBody,
  readQuery,
  respond,
  table,
  text,
  userConsentTo,
  withConsentedge,
  withdraw,
  type DeclarationId,
  type FeatureId,
  type Labelled,
  type Options,
  type Reach,
  type Refused,
  type StepResult,
} from "../src/index.ts";
import { compose, drafts, jobs, previews, track, users, type Draft } from "./support/app.ts";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
/** Assignable both ways: for types that are equal but written differently. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
function assert<_T extends true>(): void {}

declare const account: Labelled<{ email: string | null; locale: string | null }, "account">;
declare const edition: Labelled<{ title: string }, "catalogue">;
declare const draft: Labelled<Draft, "newsletter" | "account">;
declare const view: Labelled<string, "performance-tracking">;

/** The IDs come from the build; the reach follows `depends-on`, through other declarations. */
export function ids(): void {
  assert<
    Equal<
      DeclarationId,
      | "account"
      | "catalogue"
      | "members-area"
      | "members-chat"
      | "newsletter"
      | "performance-tracking"
      | "reading-habits"
      | "team-directory"
    >
  >();
  assert<Equal<FeatureId, "digest" | "insights" | "directory">>();
  assert<Equal<Reach<"account">, "account">>();
  assert<Equal<Reach<"newsletter">, "newsletter" | "account" | "catalogue">>();
  assert<Equal<Reach<"performance-tracking">, "performance-tracking" | "account">>();
}

/** A declaration ID that the build does not have is a compile error, wherever it is written. */
export function unknownIds(): void {
  // @ts-expect-error not a declaration of the build
  declaration("newsletters");
  // @ts-expect-error not a declaration of the build
  void consentTo("performance");
  // @ts-expect-error not a feature
  void consentToFeature("newsletter");
  // @ts-expect-error not a declaration of the build
  void userConsentTo("u1", "tracking");
  // @ts-expect-error not a declaration of the build
  void withdraw(["newsletter", "nope"]);
  // @ts-expect-error not a declaration of the build
  readQuery("analytics", "ref");
  // @ts-expect-error not a declaration of the build
  void readBody("signup", v.object({}));
  // @ts-expect-error not a declaration of the build
  text("accounts");
  // @ts-expect-error not a declaration of the build
  kv("CACHE", { declaration: "cache", prefix: "x:", subject: null });
  // @ts-expect-error not a declaration of the build
  r2("FILES", { declaration: "files", prefix: "x/", subject: "person" });
  // @ts-expect-error not a declaration of the build
  queue("JOBS", { declaration: "jobs" });
}

/** A step takes only data whose labels its declaration reaches, and adds its own label. */
export async function steps(): Promise<void> {
  const result = await compose(account, edition);
  assert<Equal<typeof result, Labelled<Draft, "newsletter" | "account" | "catalogue"> | Refused>>();
  // Plain values are taken as they are; the result is still labelled with the declaration.
  const plain = await compose({ email: "a", locale: null }, { title: "May" });
  assert<Equal<typeof plain, Labelled<Draft, "newsletter"> | Refused>>();
  // A refusal of an earlier step can be handed on.
  const tracked = await track(view);
  void track(tracked as Refused);

  // @ts-expect-error performance-tracking does not depend on newsletter
  void track(draft);
  // @ts-expect-error the value inside has another type
  void compose(edition, edition);
  // @ts-expect-error an argument is missing
  void compose(account);

  // A label cannot be dropped by assignment; it can be widened.
  // @ts-expect-error "account" is missing
  const narrowed: Labelled<Draft, "newsletter"> = draft;
  const widened: Labelled<Draft, "newsletter" | "account" | "catalogue"> = draft;
  void [narrowed, widened];

  // Parts and combinations keep every label.
  assert<
    Equal<
      ReturnType<typeof field<Draft, "to", "newsletter" | "account">>,
      Labelled<string, "newsletter" | "account">
    >
  >();
  const both = combine({ draft, view, n: 1 });
  assert<
    Equal<
      typeof both,
      Labelled<
        { draft: Draft; view: string; n: 1 },
        "newsletter" | "account" | "performance-tracking"
      >
    >
  >();
}

/** A decorated member: parameters within the reach, a result that keeps every label. */
export class Members {
  @declaration("newsletter")
  async fine(
    input: Labelled<Draft, "newsletter" | "account">,
  ): StepResult<number, "newsletter" | "account"> {
    void input;
    return label(1);
  }

  // @ts-expect-error a parameter is labelled outside the reach of the declaration
  @declaration("newsletter")
  async outside(
    input: Labelled<string, "performance-tracking">,
  ): StepResult<number, "newsletter" | "performance-tracking"> {
    void input;
    return label(1);
  }

  // @ts-expect-error the result drops the label of the parameter
  @declaration("newsletter")
  async dropped(input: Labelled<Draft, "account">): StepResult<number, "newsletter"> {
    void input;
    return label(1);
  }

  // @ts-expect-error the result drops the declaration's own label
  @declaration("newsletter")
  async unlabelled(input: Labelled<Draft, "account">): StepResult<number, "account"> {
    void input;
    return label(1);
  }

  // @ts-expect-error the result must admit a refusal
  @declaration("newsletter")
  async certain(): Promise<Labelled<number, "newsletter">> {
    return label(1);
  }
}

/** Stores: reads are labelled by column, writes take what the column's declaration reaches. */
export async function stores(): Promise<void> {
  const row = await users.first(["email", "digest_day"], { id: "u1" });
  assert<
    Same<
      typeof row,
      Labelled<{ email: string | null; digest_day: string | null }, "account" | "newsletter"> | null
    >
  >();
  const id = await users.first(["id"]);
  assert<Same<typeof id, Labelled<{ id: string }, "account"> | null>>();

  // @ts-expect-error not a column of the table
  void users.select(["phone"]);
  // @ts-expect-error not a column of the table
  void users.select(["email"], { phone: "1" });
  // @ts-expect-error a number does not fit a text column
  void users.insert({ id: 1 });
  // @ts-expect-error a newsletter value does not fit an account column
  void users.update({ id: "u1" }, { email: field(draft, "to") });
  // Account data fits a newsletter column: newsletter depends on account.
  void drafts.insert({
    user_id: field(account, "email") as Labelled<string, "account">,
    created_at: 1,
  });
  // @ts-expect-error tracking data does not fit a newsletter column
  void drafts.insert({ user_id: "u1", subject_line: view });

  // @ts-expect-error tracking data does not fit a newsletter store
  void previews.put("u1", view as Labelled<Draft, "performance-tracking">);
  // @ts-expect-error the value does not have the store's shape
  void previews.put("u1", { to: "a" });
  // @ts-expect-error tracking data does not fit a newsletter queue
  void jobs.send(view as Labelled<Draft, "performance-tracking">);
  const preview = await previews.get("u1");
  assert<Equal<typeof preview, Labelled<Draft, "newsletter" | "account" | "catalogue"> | null>>();

  // An age is given per declaration of the table's columns.
  table("DB", "t", {
    subject: { column: "id", kind: "person" },
    // @ts-expect-error no column of the table belongs to performance-tracking
    age: { "performance-tracking": { column: "at", unit: "ms" } },
    columns: { id: text("account", "not null") },
  });
}

/** Outputs: a result that may be a refusal has to be looked at first. */
export async function outputs(): Promise<void> {
  const result = await compose(account, edition);
  // @ts-expect-error a refusal is not a response body
  void respond(result);
  if (!isRefused(result)) void respond(result);
  // @ts-expect-error a labelled value inside plain data would lose its check; combine it instead
  void respond({ draft });
  void respond(combine({ draft, note: "sent" }));
  void respond({ ok: true, list: [1, "two", null] });
}

/** The wrapper's result is what a Worker exports. */
export function entry(options: Options): ExportedHandler<Env> {
  return withConsentedge<Env>(() => options, {
    fetch: () => new Response(null),
    queue: async (batch) => {
      for (const message of batch.messages) await jobs.receive(message, () => undefined);
    },
  });
}

test("the wiring above is checked by the compiler", () => {
  // The type check (`pnpm typecheck`) is the test. This keeps the file in the test run.
  expect(typeof ids).toBe("function");
});
