import { expect, test } from "vitest";
import { PurposeFileSchema, StoresFileSchema } from "../src/index.ts";
import { parseYaml, validateYaml } from "../src/format/yaml.ts";

function parsed(text: string) {
  const result = parseYaml("privacy/x.yaml", text);
  if (!result.ok) throw new Error("expected the YAML to parse");
  return result.source;
}

const PURPOSE = `# a comment
class: personal
owner: person
instrument: consent
optional: true
revision: 1
data:
  contact.email: [collect, store]
section: sections/x.md
`;

test("parses a purpose file and validates it", () => {
  const result = validateYaml(parsed(PURPOSE), PurposeFileSchema);
  expect(result).toEqual({
    ok: true,
    value: {
      class: "personal",
      owner: "person",
      instrument: "consent",
      optional: true,
      revision: 1,
      data: { "contact.email": ["collect", "store"] },
      section: "sections/x.md",
    },
  });
});

test("a syntax error names file, line and column", () => {
  const result = parseYaml("privacy/x.yaml", "class: personal\ndata: [unclosed\nowner: person\n");
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.diagnostics[0]).toMatchObject({
    severity: "error",
    code: "yaml_syntax",
    file: "privacy/x.yaml",
  });
  expect(result.diagnostics[0]?.line).toBeGreaterThanOrEqual(2);
});

test("a duplicate key is an error on its line", () => {
  const result = parseYaml("privacy/x.yaml", "class: personal\nowner: person\nclass: public\n");
  expect(result).toMatchObject({ ok: false, diagnostics: [{ code: "yaml_syntax", line: 3 }] });
});

test("a wrong value is reported on its line with the member's path", () => {
  const result = validateYaml(
    parsed(PURPOSE.replace("instrument: consent", "instrument: permission")),
    PurposeFileSchema,
  );
  expect(result).toMatchObject({
    ok: false,
    diagnostics: [{ code: "schema", file: "privacy/x.yaml", line: 4, column: 1 }],
  });
  if (!result.ok) expect(result.diagnostics[0]?.message).toMatch(/^instrument: /);
});

test("YAML 1.2 booleans only: yes is not a boolean", () => {
  const result = validateYaml(
    parsed(PURPOSE.replace("optional: true", "optional: yes")),
    PurposeFileSchema,
  );
  expect(result).toMatchObject({ ok: false, diagnostics: [{ line: 5 }] });
});

test("an unknown member is named and located", () => {
  const result = validateYaml(parsed(`${PURPOSE}purpose: marketing\n`), PurposeFileSchema);
  expect(result).toMatchObject({
    ok: false,
    diagnostics: [{ line: 10, message: 'Unknown member "purpose"' }],
  });
});

test("a missing member is reported at its parent", () => {
  const result = validateYaml(parsed(PURPOSE.replace("revision: 1\n", "")), PurposeFileSchema);
  expect(result).toMatchObject({
    ok: false,
    diagnostics: [{ line: 2, message: 'Missing member "revision"' }],
  });
});

test("a problem inside a list item is reported on the item's line", () => {
  const result = validateYaml(
    parsed(PURPOSE.replace("[collect, store]", "\n    - collect\n    - sell")),
    PurposeFileSchema,
  );
  expect(result).toMatchObject({ ok: false, diagnostics: [{ line: 10, column: 7 }] });
});

test("an invalid section object is reported inside the object", () => {
  const result = validateYaml(
    parsed(
      PURPOSE.replace("section: sections/x.md", "section:\n  path: sections/x.md\n  locale: 12"),
    ),
    PurposeFileSchema,
  );
  expect(result.ok).toBe(false);
  if (!result.ok)
    expect(result.diagnostics.every((d) => d.line !== undefined && d.line >= 9)).toBe(true);
});

test("an empty file is an error on line 1", () => {
  const result = validateYaml(parsed(""), StoresFileSchema);
  expect(result).toMatchObject({ ok: false, diagnostics: [{ line: 1 }] });
});

test("locate finds keys that contain dots from a dotted path", () => {
  const source = parsed(
    "stores:\n  - id: d1:a\n    items:\n      x.y: [example/a]\n  - id: d1:b\n    items:\n      repo.summary: [example/a]\n",
  );
  expect(source.locate(["stores", "1", "items", "repo", "summary"])).toEqual({
    line: 7,
    column: 7,
  });
  expect(source.locate(["stores", 0, "items", "x.y", 0])).toEqual({ line: 4, column: 13 });
  // A member that does not exist resolves to its nearest ancestor.
  expect(source.locate(["stores", 1, "derivedFrom", 0])).toEqual({ line: 5, column: 5 });
  expect(source.locate(["nothing"])).toEqual({ line: 1, column: 1 });
});
