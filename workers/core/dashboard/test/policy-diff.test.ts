import { expect, test } from "vitest";
import { addPattern } from "../src/admin/policy-editor.ts";
import { diffSections, summarise } from "../src/shared/lib/diff.ts";
import { HEADER_TITLE, policySections } from "../src/shared/lib/policy-diff.ts";
import { POLICY } from "./fixtures.ts";

test("a policy is its header, its free text and its declarations, in document order", () => {
  const sections = policySections(POLICY);
  expect(sections.map((section) => section.title)).toEqual([
    HEADER_TITLE,
    undefined,
    "account",
    "newsletter",
    "analytics",
  ]);
  expect(sections[0]?.text).toBe("locale: en");
  expect(sections[1]?.text).toContain("{{controller.name}} runs this shop.");
  expect(sections[4]?.text).toBe(
    [
      "revision: 2",
      "optional: true",
      "owner: person",
      "category: measurement",
      "depends-on: account",
      "hosts: *.analytics.example",
      "cookies: _stats_*",
      "",
      "## Analytics",
      "",
      "We count page views.",
    ].join("\n"),
  );
});

test("the same policy has no differences", () => {
  expect(summarise(diffSections(policySections(POLICY), policySections(POLICY)))).toEqual({
    unchanged: 5,
    added: 0,
    removed: 0,
    changed: 0,
  });
});

test("a changed attribute is one changed declaration, named, with the words marked", () => {
  const next = addPattern(POLICY, "analytics", "cookies", "_ga");
  const changes = diffSections(policySections(POLICY), policySections(next.ok ? next.content : ""));
  expect(summarise(changes)).toMatchObject({ changed: 1, unchanged: 4 });
  const changed = changes.find((change) => change.kind === "changed");
  expect(changed?.kind === "changed" && changed.after.title).toBe("analytics");
  expect(changed?.kind === "changed" && changed.parts).toContainEqual({
    kind: "added",
    text: "_ga, ",
  });
});

test("a changed text block and a new declaration", () => {
  const edited = POLICY.replace("Once a month", "Twice a month").replace(
    "<!-- consentedge:declaration\nid: analytics",
    [
      "<!-- consentedge:declaration",
      "id: chat",
      "optional: true",
      "owner: person",
      "category: experience",
      "-->",
      "",
      "## Chat",
      "",
      "Talk to us.",
      "",
      "<!-- /consentedge:declaration -->",
      "",
      "<!-- consentedge:declaration\nid: analytics",
    ].join("\n"),
  );
  const changes = diffSections(policySections(POLICY), policySections(edited));
  expect(changes.map((change) => change.kind)).toEqual([
    "unchanged",
    "unchanged",
    "unchanged",
    "changed",
    "added",
    "unchanged",
  ]);
  const added = changes[4];
  expect(added?.kind === "added" && added.section.title).toBe("chat");
});

test("content that does not parse is still compared, paragraph by paragraph", () => {
  const sections = policySections("First paragraph.\r\n\r\nSecond one.\n\n\n");
  expect(sections).toEqual([
    { hash: "First paragraph.", text: "First paragraph." },
    { hash: "Second one.", text: "Second one." },
  ]);
});
