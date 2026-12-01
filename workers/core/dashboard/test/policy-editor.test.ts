import { parsePrivacyMd } from "@consentedge/schema";
import type { Policy } from "@consentedge/schema";
import { expect, test } from "vitest";
import {
  addPattern,
  candidateOf,
  candidateWith,
  candidateWithHeader,
  compareWith,
  declarationOf,
  draftOf,
  emptyDraft,
  entries,
  fixRevisions,
  headerOf,
  issueField,
  skeleton,
  withoutDeclaration,
} from "../src/admin/policy-editor.ts";
import { POLICY } from "./fixtures.ts";

function policyOf(content: string): Policy {
  const parsed = parsePrivacyMd(content);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed.policy;
}

const policy = policyOf(POLICY);

test("the fixture is a valid policy, and writing it back changes nothing", () => {
  expect(policy.declarations.map((entry) => entry.id)).toEqual([
    "account",
    "newsletter",
    "analytics",
  ]);
  expect(candidateOf(policy).content).toBe(POLICY);
});

test("the starting point for a new site is a valid policy of that site", () => {
  const parsed = parsePrivacyMd(skeleton("blog", "de"));
  expect(parsed.ok && [parsed.policy.app, parsed.policy.locale]).toEqual(["blog", "de"]);
  expect(parsed.ok && parsed.policy.declarations).toHaveLength(1);
});

test("a declaration becomes a form and comes back unchanged", () => {
  for (const declaration of policy.declarations) {
    expect(declarationOf(draftOf(declaration))).toEqual(declaration);
  }
  const draft = draftOf(policy.declarations[2] ?? policy.declarations[0]!);
  expect(draft).toMatchObject({
    id: "analytics",
    revision: "2",
    optional: true,
    category: "measurement",
    dependsOn: "account",
    hosts: "*.analytics.example",
    cookies: "_stats_*",
    retention: "",
  });
});

test("lists are written with commas; empty entries are dropped", () => {
  expect(entries(" a , b,, c ")).toEqual(["a", "b", "c"]);
  expect(entries("")).toEqual([]);
});

test("applying an unchanged form gives the same file", () => {
  const candidate = candidateWith(policy, "newsletter", draftOf(policy.declarations[1]!));
  expect(candidate.result.ok).toBe(true);
  expect(candidate.content).toBe(POLICY);
});

test("a change in the form is written into the file and read back", () => {
  const draft = draftOf(policy.declarations[1]!);
  draft.cookies = "nl_seen, nl_*";
  draft.storage = "newsletter.*";
  draft.scripts = "cdn.mailer.example/embed/*.js, /js/nl.js";
  draft.hosts = "api.mailer.example";
  draft.jurisdiction = "EU, US-CA";
  draft.retention = "P2Y";
  draft.data.push({ item: "contact.name", operations: ["use"] });
  const candidate = candidateWith(policy, "newsletter", draft);
  expect(candidate.result.ok).toBe(true);
  expect(candidate.content).toContain("cookies: nl_*, nl_seen");
  expect(candidate.content).toContain("scripts: /js/nl.js, cdn.mailer.example/embed/*.js");
  const changed = candidate.result.ok ? candidate.result.policy.declarations[1] : undefined;
  expect(changed).toMatchObject({
    cookies: ["nl_*", "nl_seen"],
    storage: ["newsletter.*"],
    hosts: ["api.mailer.example"],
    jurisdiction: ["EU", "US-CA"],
    retention: "P2Y",
    data: { "contact.email": ["share", "use"], "contact.name": ["use"] },
  });
});

test("a new declaration is added at the end of the policy", () => {
  const draft = {
    ...emptyDraft(),
    id: "chat",
    category: "experience",
    scripts: "widget.chat.example",
    text: "## Chat\n\nTalk to us.",
  };
  const candidate = candidateWith(policy, null, draft);
  expect(candidate.result.ok).toBe(true);
  expect(candidate.result.ok && candidate.result.policy.body.at(-1)).toEqual({
    declaration: "chat",
  });
  expect(candidate.content.trimEnd().endsWith("<!-- /consentedge:declaration -->")).toBe(true);
});

test("renaming a declaration keeps its place in the policy", () => {
  const draft = { ...draftOf(policy.declarations[1]!), id: "news" };
  const candidate = candidateWith(policy, "newsletter", draft);
  expect(
    candidate.result.ok && candidate.result.policy.body.map((part) => Object.values(part)[0]),
  ).toEqual([
    policy.body[0] && "text" in policy.body[0] ? policy.body[0].text : "",
    "account",
    "news",
    "analytics",
  ]);
});

test("what the format does not allow is reported by the parser, with its line and attribute", () => {
  const draft = draftOf(policy.declarations[1]!);
  draft.cookies = "two**stars";
  draft.hosts = "https://not-a-host/";
  draft.revision = "";
  const candidate = candidateWith(policy, "newsletter", draft);
  expect(candidate.result.ok).toBe(false);
  const issues = candidate.result.ok ? [] : candidate.result.issues;
  const fields = issues.map((issue) => issueField(candidate.content, issue));
  expect(fields).toEqual(expect.arrayContaining(["cookies", "hosts", "revision"]));
  for (const issue of issues) {
    expect(issue.line).toBeGreaterThan(0);
    // An issue names where and what was expected, never the value.
    expect(issue.message).not.toContain("two**stars");
  }
});

test("the rules of a policy are checked too: an optional declaration needs a category and a text", () => {
  const blank = candidateWith(policy, null, { ...emptyDraft(), id: "extra" });
  expect(
    blank.result.ok ? [] : blank.result.issues.map((issue) => issueField(blank.content, issue)),
  ).toContain("category");
  const noText = candidateWith(policy, null, {
    ...emptyDraft(),
    id: "extra",
    category: "marketing",
  });
  expect(noText.result.ok ? [] : noText.result.issues.map((issue) => issue.code)).toEqual([
    "optional_without_text",
  ]);
  // A required declaration without a category gets the default, and needs no text.
  const required = candidateWith(policy, null, { ...emptyDraft(), id: "extra", optional: false });
  expect(required.result.ok && required.result.policy.declarations.at(-1)?.category).toBe(
    "necessary",
  );
  const duplicate = candidateWith(policy, null, {
    ...emptyDraft(),
    id: "account",
    optional: false,
  });
  expect(duplicate.result.ok ? [] : duplicate.result.issues.map((issue) => issue.code)).toContain(
    "duplicate_declaration",
  );
});

test("an issue in a text block or on a marker has no attribute", () => {
  expect(issueField("<!-- consentedge:policy\napp: x\n-->\ntext: here", { line: 1 })).toBeNull();
  expect(issueField("<!-- consentedge:policy\napp: x\n-->", { line: 2 })).toBe("app");
  expect(issueField("a\nb", { line: 9 })).toBeNull();
  expect(issueField("Some text", { line: 1 })).toBeNull();
});

test("a declaration can be removed, with its place in the policy", () => {
  const next = withoutDeclaration(policy, "newsletter");
  expect(next.declarations.map((entry) => entry.id)).toEqual(["account", "analytics"]);
  expect(candidateOf(next).result.ok).toBe(true);
  // Removing one that another depends on is the parser's to refuse.
  const broken = candidateOf(withoutDeclaration(policy, "account"));
  expect(broken.result.ok ? [] : broken.result.issues.map((issue) => issue.code)).toContain(
    "unknown_dependency",
  );
});

test("the header form sets the language and the added categories", () => {
  const header = headerOf(policy);
  expect(header).toEqual({ locale: "en", categories: [] });
  const next = candidateWithHeader(policy, {
    locale: "en-GB",
    categories: [
      { id: "performance", base: "measurement", label: "Performance" },
      { id: "", base: "marketing", label: "" },
    ],
  });
  expect(next.content).toContain('category: performance = measurement "Performance"');
  expect(next.result.ok && next.result.policy.categories).toEqual([
    { id: "performance", base: "measurement", label: "Performance" },
  ]);
  const bad = candidateWithHeader(policy, { locale: "not a locale", categories: [] });
  expect(bad.result.ok).toBe(false);
});

test("a pattern is added to a declaration once", () => {
  const added = addPattern(POLICY, "analytics", "cookies", " _ga ");
  expect(added.ok && added.policy.declarations[2]?.cookies).toEqual(["_ga", "_stats_*"]);
  const again = added.ok ? addPattern(added.content, "analytics", "cookies", "_ga") : added;
  expect(again.ok && again.content).toBe(added.ok && added.content);
  expect(addPattern(POLICY, "analytics", "hosts", "cdn.example").ok).toBe(true);
  expect(addPattern(POLICY, "analytics", "scripts", "cdn.example/a.js").ok).toBe(true);
  expect(addPattern(POLICY, "analytics", "storage", "stats.*").ok).toBe(true);
});

test("a pattern that is none, or a declaration that is not there, is refused with a reason", () => {
  const bad = addPattern(POLICY, "analytics", "hosts", "https://x/");
  expect(bad.ok).toBe(false);
  expect(bad.ok ? [] : bad.issues.map((issue) => issue.line)).not.toContain(0);
  const missing = addPattern(POLICY, "nope", "cookies", "a");
  expect(missing.ok ? "" : missing.issues[0]?.message).toContain("no such declaration");
  expect(addPattern("not a policy", "analytics", "cookies", "a").ok).toBe(false);
});

test("the comparison with the version in force is the schema package's", async () => {
  expect(await compareWith(POLICY, POLICY)).toMatchObject({ changed: false, tier: "editorial" });
  expect(await compareWith(null, POLICY)).toMatchObject({ errors: [] });
  expect(await compareWith(POLICY, "broken")).toBeNull();
  const added = addPattern(POLICY, "analytics", "cookies", "_ga");
  const comparison = await compareWith(POLICY, added.ok ? added.content : "");
  expect(comparison?.tier).toBe("breaking");
  expect(comparison?.errors.map((error) => error.code)).toEqual(["breaking_without_revision"]);
  expect(comparison?.reasons[0]).toMatchObject({ code: "cookie_pattern_added", subject: "_ga" });
});

test("the revisions a change needs are set, and no others", async () => {
  const added = addPattern(POLICY, "analytics", "cookies", "_ga");
  const fixed = await fixRevisions(POLICY, added.ok ? added.content : "");
  expect(policyOf(fixed).declarations.map((entry) => entry.revision)).toEqual([1, 1, 3]);
  const after = await compareWith(POLICY, fixed);
  expect(after?.errors).toEqual([]);
  expect(after?.askAgain).toEqual(["analytics"]);

  // A pattern added to a required declaration is additive: nothing to raise.
  const required = addPattern(POLICY, "account", "cookies", "csrf");
  const content = required.ok ? required.content : "";
  expect(await fixRevisions(POLICY, content)).toBe(content);

  // A revision raised by hand is allowed: it stays, as a new revision with a note.
  const raised = candidateWith(policy, "newsletter", {
    ...draftOf(policy.declarations[1]!),
    revision: "5",
  });
  expect(await fixRevisions(POLICY, raised.content)).toBe(raised.content);
  const byHand = await compareWith(POLICY, raised.content);
  expect(byHand?.errors).toEqual([]);
  expect(byHand?.notes.map((note) => [note.code, note.declaration])).toEqual([
    ["revision_raised_without_breaking_change", "newsletter"],
  ]);
  expect(byHand?.askAgain).toEqual(["newsletter"]);

  // Without a version in force, and for content that does not parse, nothing changes.
  expect(await fixRevisions(null, content)).toBe(content);
  expect(await fixRevisions(POLICY, "broken")).toBe("broken");
});

test("zones and deletion rules are fields of the form, written and read by the schema package", () => {
  const draft = draftOf(policy.declarations[2]!);
  expect([draft.zones, draft.deletion]).toEqual(["", []]);
  const candidate = candidateWith(policy, "analytics", {
    ...draft,
    zones: " /shop/*, /portal/* ",
    deletion: [
      {
        kind: "host",
        pattern: "*.analytics.example",
        how: "user",
        text: "Sign in there and delete your profile.",
        link: "https://privacy.analytics.example/delete",
      },
      // A row that was added and never filled in is not written.
      { kind: "store", pattern: " ", how: "manual", text: "", link: "" },
    ],
  });
  // The file lists zones in canonical order.
  expect(candidate.content).toContain("zones: /portal/*, /shop/*");
  expect(candidate.content).toContain(
    'deletion: host *.analytics.example = user "Sign in there and delete your profile." https://privacy.analytics.example/delete',
  );
  if (!candidate.result.ok) throw new Error(JSON.stringify(candidate.result.issues));
  const written = candidate.result.policy.declarations.find((entry) => entry.id === "analytics");
  expect(written?.zones).toEqual(["/portal/*", "/shop/*"]);
  expect(written?.deletion).toEqual([
    {
      kind: "host",
      pattern: "*.analytics.example",
      how: "user",
      text: "Sign in there and delete your profile.",
      link: "https://privacy.analytics.example/delete",
    },
  ]);
  // The form reads back what it wrote.
  expect(written && declarationOf(draftOf(written))).toEqual(written);
});

test("a zone or a deletion rule the format does not allow is named by the parser, with its attribute", () => {
  const draft = draftOf(policy.declarations[2]!);
  const located = (candidate: ReturnType<typeof candidateWith>) =>
    candidate.result.ok
      ? []
      : candidate.result.issues.map((issue) => [issue.code, issueField(candidate.content, issue)]);
  expect(located(candidateWith(policy, "analytics", { ...draft, zones: "portal" }))).toEqual([
    ["invalid_value", "zones"],
  ]);
  const rule = { kind: "host", pattern: "other.example", how: "manual", link: "" } as const;
  // A quote in the text, and a host the declaration does not send to.
  expect(
    located(
      candidateWith(policy, "analytics", {
        ...draft,
        deletion: [{ ...rule, pattern: "*.analytics.example", text: 'Say "delete".' }],
      }),
    ),
  ).toEqual([["invalid_value", "deletion"]]);
  expect(
    located(
      candidateWith(policy, "analytics", { ...draft, deletion: [{ ...rule, text: "Ask them." }] }),
    ).map(([code]) => code),
  ).toEqual(["deletion_host_not_declared"]);
});
