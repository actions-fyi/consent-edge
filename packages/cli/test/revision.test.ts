import { parsePrivacyMd } from "@consentedge/schema";
import { expect, test } from "vitest";
import { raiseRevisions } from "../src/index.ts";

const POLICY = `<!-- consentedge:policy
app: example
locale: en
-->

<!-- consentedge:declaration
id: account
revision: 1
optional: false
owner: person
-->

Your account.

<!-- /consentedge:declaration -->

<!-- consentedge:declaration
# No revision line: the default is 1.
id: catalogue
optional: false
owner: public
-->

revision: 7 is text here, not an attribute.

<!-- /consentedge:declaration -->
`;

function lines(text: string): Record<string, number> {
  const parsed = parsePrivacyMd(text);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed.lines;
}

function revisions(text: string): Record<string, number> {
  const parsed = parsePrivacyMd(text);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return Object.fromEntries(parsed.policy.declarations.map((entry) => [entry.id, entry.revision]));
}

test("only the revision line changes", () => {
  const at = lines(POLICY);
  const raised = raiseRevisions(POLICY, [{ line: at["account"] ?? 0, revision: 2 }]);
  expect(raised).toBe(POLICY.replace("revision: 1", "revision: 2"));
  expect(revisions(raised)).toEqual({ account: 2, catalogue: 1 });
});

test("a declaration without a revision line gets one after its id", () => {
  const at = lines(POLICY);
  const raised = raiseRevisions(POLICY, [{ line: at["catalogue"] ?? 0, revision: 2 }]);
  expect(raised).toBe(POLICY.replace("id: catalogue\n", "id: catalogue\nrevision: 2\n"));
  expect(revisions(raised)).toEqual({ account: 1, catalogue: 2 });
});

test("several declarations are raised at once, in any order", () => {
  const at = lines(POLICY);
  const raises = [
    { line: at["catalogue"] ?? 0, revision: 5 },
    { line: at["account"] ?? 0, revision: 3 },
  ];
  expect(revisions(raiseRevisions(POLICY, raises))).toEqual({ account: 3, catalogue: 5 });
  // The argument is not changed.
  expect(raises[0]?.line).toBe(at["catalogue"]);
});

test("line ends are kept", () => {
  const windows = POLICY.replaceAll("\n", "\r\n");
  const at = lines(windows);
  const raised = raiseRevisions(windows, [
    { line: at["account"] ?? 0, revision: 2 },
    { line: at["catalogue"] ?? 0, revision: 2 },
  ]);
  expect(raised).toBe(
    windows
      .replace("revision: 1\r\n", "revision: 2\r\n")
      .replace("id: catalogue\r\n", "id: catalogue\r\nrevision: 2\r\n"),
  );
});

test("a line that does not open a declaration is refused", () => {
  expect(() => raiseRevisions(POLICY, [{ line: 1, revision: 2 }])).toThrow(RangeError);
});
