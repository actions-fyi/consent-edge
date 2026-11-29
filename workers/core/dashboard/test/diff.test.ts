import { expect, test } from "vitest";
import {
  diffSections,
  diffWords,
  similarity,
  summarise,
  tokens,
  type WordPart,
} from "../src/shared/lib/diff.ts";

const before = (parts: WordPart[]): string =>
  parts
    .filter((part) => part.kind !== "added")
    .map((part) => part.text)
    .join("");
const after = (parts: WordPart[]): string =>
  parts
    .filter((part) => part.kind !== "removed")
    .map((part) => part.text)
    .join("");

test("tokens keep every character", () => {
  const text = "One  two\nthree. ";
  expect(tokens(text).join("")).toBe(text);
});

test("a word comparison reproduces both texts", () => {
  const a = "We send you news about new products.";
  const b = "We send you news about new products and offers from our partners.";
  const parts = diffWords(a, b);
  expect(before(parts)).toBe(a);
  expect(after(parts)).toBe(b);
  expect(parts.filter((part) => part.kind === "added").map((part) => part.text)).toEqual([
    "products and offers from our partners.",
  ]);
  expect(parts.filter((part) => part.kind === "removed").map((part) => part.text)).toEqual([
    "products.",
  ]);
});

test("equal texts are one unchanged part, and empty ones none", () => {
  expect(diffWords("Same text.", "Same text.")).toEqual([{ kind: "same", text: "Same text." }]);
  expect(diffWords("", "")).toEqual([]);
  expect(diffWords("", "new")).toEqual([{ kind: "added", text: "new" }]);
  expect(diffWords("old", "")).toEqual([{ kind: "removed", text: "old" }]);
});

test("a replaced word in the middle is marked on both sides", () => {
  const parts = diffWords("kept for 90 days", "kept for 2 years");
  expect(parts).toEqual([
    { kind: "same", text: "kept for " },
    { kind: "removed", text: "90 days" },
    { kind: "added", text: "2 years" },
  ]);
});

test("texts too long to compare are reported as replaced", () => {
  const a = Array.from({ length: 2100 }, (_, index) => `a${index}`).join(" ");
  const b = Array.from({ length: 2100 }, (_, index) => `b${index}`).join(" ");
  expect(diffWords(a, b)).toEqual([
    { kind: "removed", text: a },
    { kind: "added", text: b },
  ]);
});

test("similarity is the share of common words", () => {
  expect(similarity("a b c d", "a b c d")).toBe(1);
  expect(similarity("a b c d", "w x y z")).toBe(0);
  expect(similarity("a b c d", "a b x y")).toBe(0.5);
  expect(similarity("", "")).toBe(1);
});

const s = (hash: string, text: string) => ({ hash, text });

test("sections with the same hash are unchanged", () => {
  const sections = [s("1", "One"), s("2", "Two")];
  expect(diffSections(sections, sections).map((change) => change.kind)).toEqual([
    "unchanged",
    "unchanged",
  ]);
});

test("an edited section is one change with its words compared", () => {
  const changes = diffSections(
    [s("1", "Intro text"), s("2", "We keep your email address for two years.")],
    [s("1", "Intro text"), s("3", "We keep your email address for three years.")],
  );
  expect(changes.map((change) => change.kind)).toEqual(["unchanged", "changed"]);
  const [, changed] = changes;
  expect(changed?.kind === "changed" && changed.before.hash).toBe("2");
  expect(changed?.kind === "changed" && changed.after.hash).toBe("3");
  expect(changed?.kind === "changed" && after(changed.parts)).toBe(
    "We keep your email address for three years.",
  );
});

test("unrelated sections at the same place are a removal and an addition", () => {
  const changes = diffSections(
    [s("1", "Cookies are small files.")],
    [s("2", "Tax law requires invoices to be kept.")],
  );
  expect(changes.map((change) => change.kind)).toEqual(["removed", "added"]);
});

test("added, removed and moved sections keep the order of the later version", () => {
  const changes = diffSections(
    [s("a", "Alpha"), s("b", "Beta"), s("c", "Gamma")],
    [s("n", "Entirely new section here"), s("a", "Alpha"), s("c", "Gamma")],
  );
  expect(
    changes.map((change) =>
      change.kind === "changed" ? "changed" : `${change.kind}:${change.section.hash}`,
    ),
  ).toEqual(["added:n", "unchanged:a", "removed:b", "unchanged:c"]);
  expect(summarise(changes)).toEqual({ unchanged: 2, added: 1, removed: 1, changed: 0 });
});

test("a first version is all additions", () => {
  expect(summarise(diffSections([], [s("1", "One"), s("2", "Two")]))).toEqual({
    unchanged: 0,
    added: 2,
    removed: 0,
    changed: 0,
  });
});
