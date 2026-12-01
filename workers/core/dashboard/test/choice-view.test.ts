import { expect, test } from "vitest";
import type { ChoiceDeclaration } from "../src/user/api.ts";
import {
  allDeclarations,
  blockText,
  blockTitle,
  choiceState,
  missingDependencies,
  switchView,
  tally,
} from "../src/user/choice-view.ts";

/** A declaration as core's choices view lists it. */
export function declaration(more: Partial<ChoiceDeclaration> = {}): ChoiceDeclaration {
  return {
    id: "newsletter",
    revision: 1,
    optional: true,
    owner: "person",
    category: "functionality",
    dependsOn: [],
    zones: [],
    markdown: "## Newsletter\n\nOnce a month we send you **news**.",
    choice: "none",
    canChoose: true,
    ...more,
  };
}

test("the title is the block's own heading, or made from the ID", () => {
  expect(blockText(declaration())).toMatchObject({ title: "Newsletter" });
  expect(blockText(declaration()).body).toHaveLength(1);
  expect(blockTitle(declaration({ id: "product-analytics", markdown: "We count." }))).toBe(
    "Product analytics",
  );
  expect(blockText(declaration({ markdown: "" }))).toEqual({ title: "Newsletter", body: [] });
});

test("the switch is on exactly when the grant reads granted", () => {
  for (const choice of ["none", "declined", "withdrawn", "outdated", "expired"] as const) {
    expect(switchView(declaration({ choice }), true), choice).toEqual({ on: false, blocked: null });
  }
  expect(switchView(declaration({ choice: "granted" }), true)).toEqual({ on: true, blocked: null });
});

test("a required declaration has no switch", () => {
  expect(switchView(declaration({ optional: false, canChoose: false }), true)).toBeNull();
});

test("a session that may not decide sees the state but cannot change it", () => {
  expect(switchView(declaration({ choice: "granted" }), false)).toEqual({
    on: true,
    blocked: "session",
  });
  expect(switchView(declaration({ canChoose: false }), true)).toEqual({
    on: false,
    blocked: "party",
  });
});

test("a declaration without a choice from core reads as undecided", () => {
  expect(choiceState({})).toBe("none");
  expect(choiceState(declaration({ choice: "expired" }))).toBe("expired");
});

const view = {
  categories: [
    {
      id: "necessary",
      base: "necessary" as const,
      label: "Necessary",
      declarations: [declaration({ id: "account", optional: false, canChoose: false })],
    },
    {
      id: "functionality",
      base: "functionality" as const,
      label: "Functionality",
      declarations: [declaration({ choice: "granted" })],
    },
    {
      id: "measurement",
      base: "measurement" as const,
      label: "Measurement",
      declarations: [
        declaration({ id: "analytics", dependsOn: ["account", "profile"] }),
        declaration({ id: "profile", choice: "withdrawn" }),
      ],
    },
  ],
};

test("declarations are listed across categories, in the order shown", () => {
  expect(allDeclarations(view).map((entry) => entry.id)).toEqual([
    "account",
    "newsletter",
    "analytics",
    "profile",
  ]);
  expect(tally(view)).toEqual({ optional: 3, on: 1 });
});

test("a declaration waits for the optional ones it depends on", () => {
  const all = allDeclarations(view);
  const analytics = all[2]!;
  // The required one it depends on needs nothing; the withdrawn one is missing.
  expect(missingDependencies(analytics, all).map((entry) => entry.id)).toEqual(["profile"]);
  expect(missingDependencies(declaration({ dependsOn: ["newsletter"] }), all)).toEqual([]);
  expect(missingDependencies(declaration({ dependsOn: ["unknown"] }), all)).toEqual([]);
});
