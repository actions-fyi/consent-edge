import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  durationSeconds,
  hashCanonical,
  hashManifest,
  hashSection,
  hashString,
  isDuration,
  ManifestSchema,
  normalizeSectionText,
  storePurposes,
  validateManifest,
  type ManifestInput,
  type ManifestIssueCode,
} from "../src/index.ts";
import { exampleManifest, firstPurpose, firstStore, h, manifest } from "./fixtures.ts";

function codes(input: unknown): { errors: ManifestIssueCode[]; warnings: ManifestIssueCode[] } {
  const result = validateManifest(input);
  return {
    errors: result.ok ? [] : result.errors.map((issue) => issue.code),
    warnings: result.warnings.map((issue) => issue.code),
  };
}

function changed(change: (draft: ManifestInput) => void): ManifestInput {
  const draft = exampleManifest();
  change(draft);
  return draft;
}

const second = {
  id: "example/billing",
  class: "personal",
  owner: "person",
  instrument: "contract",
  optional: false,
  revision: 1,
  data: { "contact.email": ["collect", "store", "use"] },
  recipients: [],
} satisfies ManifestInput["purposes"][number];

describe("section text (§3)", () => {
  test("normalises to NFC", () => {
    expect(normalizeSectionText("é")).toBe("é");
  });

  test("converts CRLF and CR to LF", () => {
    expect(normalizeSectionText("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
  });

  test("removes trailing spaces and tabs on every line and newlines at the end", () => {
    expect(normalizeSectionText("a  \nb\t \n\n  c\n\n\n")).toBe("a\nb\n\n  c");
    expect(normalizeSectionText("a \r\n")).toBe("a");
    expect(normalizeSectionText(" \n \n")).toBe("");
  });

  test("keeps leading whitespace and blank lines inside the text", () => {
    expect(normalizeSectionText("  a\n\n\tb")).toBe("  a\n\n\tb");
  });

  test("is idempotent", () => {
    const text = "Titel \r\n\r\nCafé  \r\n- a\t\n\n";
    expect(normalizeSectionText(normalizeSectionText(text))).toBe(normalizeSectionText(text));
  });

  test("hashSection hashes the normalised text as UTF-8 (fixed vector)", async () => {
    const expected = "sha256:25d51d567d72b333087de7fdf05067f089355b2b75382622942331f7fad1326e";
    expect(await hashSection("Wir nutzen KI.\n\nZeile zweié")).toBe(expected);
    expect(await hashSection("Wir nutzen KI.  \r\n\r\nZeile zweié\t\r\n\r\n")).toBe(expected);
  });

  test("any other edit changes the hash", async () => {
    expect(await hashSection("a b")).not.toBe(await hashSection("a  b"));
    expect(await hashSection("a")).toBe(await hashString("a"));
  });
});

describe("durations", () => {
  test.each([
    ["P90D", 90 * 86400],
    ["P1Y", 365 * 86400],
    ["P1M", 30 * 86400],
    ["P2W", 14 * 86400],
    ["P1Y6M", (365 + 180) * 86400],
    ["PT12H", 12 * 3600],
    ["P1DT1H1M1S", 86400 + 3661],
    ["PT0S", 0],
  ])("%s is %d seconds", (duration, seconds) => {
    expect(isDuration(duration)).toBe(true);
    expect(durationSeconds(duration)).toBe(seconds);
  });

  test.each(["", "P", "PT", "90D", "P90", "P1.5D", "P-1D", "p90d", "P1D2Y", "P1DT", 90])(
    "rejects %j",
    (value) => {
      expect(isDuration(value)).toBe(false);
    },
  );

  test("durationSeconds throws for other strings", () => {
    expect(() => durationSeconds("90 days")).toThrow(TypeError);
  });
});

describe("manifest schema (§3)", () => {
  test("accepts an example", () => {
    const parsed = v.safeParse(ManifestSchema, exampleManifest());
    expect(parsed.success).toBe(true);
  });

  test("accepts the per-section regions and locale extension, cookies and features", () => {
    const input = changed((draft) => {
      const purpose = firstPurpose(draft);
      purpose.section = {
        path: "sections/a.de.md",
        hash: h("1"),
        regions: ["EU", "CH"],
        locale: "de",
      };
      purpose.cookies = ["_session"];
      draft.features = [{ id: "summaries", purposes: ["example/ai-summaries"] }];
    });
    expect(v.is(ManifestSchema, input)).toBe(true);
  });

  test("a declaration needs no section, retention or routes", () => {
    expect(
      v.is(
        ManifestSchema,
        changed((draft) => draft.purposes.push(second)),
      ),
    ).toBe(true);
  });

  test.each<[string, (draft: ManifestInput) => void]>([
    ["unknown version", (d) => Object.assign(d, { v: 1 })],
    ["unknown member", (d) => Object.assign(d, { note: "free text" })],
    ["unknown member in a purpose", (d) => Object.assign(firstPurpose(d), { legalBasis: "x" })],
    [
      "unknown member in a section",
      (d) => Object.assign(firstPurpose(d).section ?? {}, { text: "x" }),
    ],
    ["bad app", (d) => void (d.app = "Example")],
    ["bad commit", (d) => void (d.commit = "HEAD")],
    ["missing stores", (d) => Reflect.deleteProperty(d, "stores")],
    ["missing lowering", (d) => Reflect.deleteProperty(d, "lowering")],
    ["bad purpose ID", (d) => void (firstPurpose(d).id = "ai-summaries")],
    ["unknown class", (d) => Object.assign(firstPurpose(d), { class: "secret" })],
    ["unknown owner", (d) => Object.assign(firstPurpose(d), { owner: "company" })],
    ["unknown instrument", (d) => Object.assign(firstPurpose(d), { instrument: "vital_interest" })],
    [
      "unknown operation",
      (d) => Object.assign(firstPurpose(d), { data: { "repo.summary": ["sell"] } }),
    ],
    [
      "repeated operation",
      (d) => void (firstPurpose(d).data = { "repo.summary": ["store", "store"] }),
    ],
    ["data item without operations", (d) => void (firstPurpose(d).data = { "repo.summary": [] })],
    ["bad data item", (d) => void (firstPurpose(d).data = { "Repo Summary": ["store"] })],
    ["revision 0", (d) => void (firstPurpose(d).revision = 0)],
    ["fractional revision", (d) => void (firstPurpose(d).revision = 1.5)],
    ["optional not boolean", (d) => Object.assign(firstPurpose(d), { optional: "yes" })],
    ["bad retention", (d) => void (firstPurpose(d).retention = "90 days")],
    ["repeated recipient", (d) => void (firstPurpose(d).recipients = ["a", "a"])],
    ["route without slash", (d) => void (firstPurpose(d).routes = ["api/x"])],
    [
      "short section hash",
      (d) => void (firstPurpose(d).section = { path: "a.md", hash: "sha256:1b7e" }),
    ],
    [
      "absolute section path",
      (d) => void (firstPurpose(d).section = { path: "/a.md", hash: h("1") }),
    ],
    [
      "empty regions",
      (d) => void (firstPurpose(d).section = { path: "a.md", hash: h("1"), regions: [] }),
    ],
    [
      "bad region",
      (d) => void (firstPurpose(d).section = { path: "a.md", hash: h("1"), regions: ["eu"] }),
    ],
    [
      "bad locale",
      (d) => void (firstPurpose(d).section = { path: "a.md", hash: h("1"), locale: "German" }),
    ],
    ["store item without purposes", (d) => void (firstStore(d).items = { "repo.summary": [] })],
    ["bad store ID", (d) => void (firstStore(d).id = "summaries")],
    ["empty derivedFrom", (d) => void (firstStore(d).derivedFrom = [])],
    ["lowering without reason", (d) => void ((d.lowering[0] ?? { reason: "" }).reason = "")],
    ["feature without purposes", (d) => void (d.features = [{ id: "f", purposes: [] }])],
  ])("rejects: %s", (_name, change) => {
    const input = changed(change);
    expect(v.is(ManifestSchema, input)).toBe(false);
    expect(codes(input).errors).toContain("schema");
  });

  test("schema errors carry a path", () => {
    const result = validateManifest(changed((d) => void (firstPurpose(d).revision = 0)));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0]?.path).toBe("purposes.0.revision");
  });
});

describe("hashManifest (§1, §5)", () => {
  test("is the hash of the canonical form and ignores key order", async () => {
    const input = exampleManifest();
    const reversed = Object.fromEntries(Object.entries(input).toReversed());
    expect(await hashManifest(input)).toBe(await hashCanonical(input));
    expect(await hashManifest(manifest())).toBe(await hashManifest(input));
    expect(await hashCanonical(reversed)).toBe(await hashManifest(input));
  });

  test("changes with any change", async () => {
    const base = await hashManifest(manifest());
    expect(await hashManifest(manifest((d) => void (d.commit = "4f1c2ac")))).not.toBe(base);
    expect(await hashManifest(manifest((d) => void (firstPurpose(d).revision = 3)))).not.toBe(base);
  });
});

describe("validateManifest rules (§3)", () => {
  test("the example is valid; its undeclared source is a warning", () => {
    const result = validateManifest(exampleManifest());
    expect(result.ok).toBe(true);
    expect(result.warnings.map((issue) => issue.code)).toEqual(["undeclared_source"]);
    expect(result.warnings[0]?.path).toBe("stores.0.derivedFrom.0");
    if (result.ok) expect(result.manifest.app).toBe("example");
  });

  test("an empty manifest is valid", () => {
    const result = validateManifest({
      v: 0,
      app: "example",
      commit: "4f1c2ab",
      purposes: [],
      stores: [],
      lowering: [],
    });
    expect(result).toMatchObject({ ok: true, warnings: [] });
  });

  test("purposes must be unique", () => {
    const input = changed((d) => d.purposes.push({ ...firstPurpose(d) }));
    expect(codes(input).errors).toEqual(["duplicate_purpose"]);
  });

  test("a purpose belongs to the manifest's app or to the catalogue", () => {
    expect(
      codes(changed((d) => d.purposes.push({ ...second, id: "other/billing" }))).errors,
    ).toEqual(["foreign_purpose"]);
    expect(
      codes(changed((d) => d.purposes.push({ ...second, id: "cat/stripe/payments" }))).errors,
    ).toEqual([]);
  });

  test("stores must be unique", () => {
    const input = changed((d) => d.stores.push({ id: "d1:summaries", items: {} }));
    expect(codes(input).errors).toEqual(["duplicate_store"]);
  });

  test("purposes referenced by a store item exist", () => {
    const input = changed((d) => {
      d.stores.push({ id: "kv:cache", items: { "repo.summary": ["example/missing"] } });
    });
    const result = validateManifest(input);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toEqual([
        expect.objectContaining({
          code: "unknown_purpose",
          severity: "error",
          path: "stores.1.items.repo.summary",
        }),
      ]);
    }
  });

  test("a store item should be stored by the purposes it names (warning)", () => {
    const input = changed((d) => {
      d.stores.push({ id: "kv:titles", items: { "repo.commit_titles": ["example/ai-summaries"] } });
    });
    expect(codes(input)).toEqual({
      errors: [],
      warnings: ["undeclared_source", "item_not_stored_by_purpose"],
    });
  });

  describe("a derived store's purposes must each be permitted for every source", () => {
    const withSource = (sourcePurposes: string[], derivedPurposes: string[]): ManifestInput =>
      changed((d) => {
        d.purposes.push(
          { ...second, retention: "P1Y" },
          {
            ...second,
            id: "example/analytics",
            retention: "P1Y",
            data: { "contact.email": ["store", "use"] },
          },
        );
        d.stores = [
          { id: "d1:users", items: { "contact.email": sourcePurposes } },
          {
            id: "d1:report",
            items: { "contact.email": derivedPurposes },
            derivedFrom: ["d1:users"],
          },
        ];
      });

    test("holds when the source names every purpose of the derived store", () => {
      expect(
        codes(withSource(["example/billing", "example/analytics"], ["example/analytics"])),
      ).toEqual({ errors: [], warnings: [] });
    });

    test("fails for each purpose the source does not name", () => {
      const result = validateManifest(
        withSource(["example/billing"], ["example/billing", "example/analytics"]),
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0]).toMatchObject({
          code: "purpose_not_permitted_for_source",
          path: "stores.1.derivedFrom.0",
        });
        expect(result.errors[0]?.message).toContain("example/analytics");
      }
    });

    test("every source is checked", () => {
      const input = withSource(["example/billing"], ["example/billing"]);
      input.stores.push({ id: "d1:other", items: { "contact.email": ["example/analytics"] } });
      (input.stores[1] ?? firstStore(input)).derivedFrom = ["d1:users", "d1:other"];
      const result = validateManifest(input);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.map((issue) => issue.path)).toEqual(["stores.1.derivedFrom.1"]);
      }
    });

    test("a purpose on any item of the source permits it", () => {
      const input = withSource(["example/billing"], ["example/analytics"]);
      const source = input.stores[0];
      if (source) source.items["contact.name"] = ["example/analytics"];
      expect(codes(input).errors).toEqual([]);
    });

    test("a source that is not a declared store is not checked, with a warning", () => {
      const input = withSource(["example/billing"], ["example/analytics"]);
      (input.stores[1] ?? firstStore(input)).derivedFrom = ["r2:uploads"];
      expect(codes(input)).toEqual({ errors: [], warnings: ["undeclared_source"] });
    });
  });

  test("a store cannot derive from itself", () => {
    const input = changed((d) => void (firstStore(d).derivedFrom = ["d1:summaries"]));
    expect(codes(input).errors).toEqual(["derived_from_self"]);
  });

  test("derivation cycles are errors", () => {
    const input = changed((d) => {
      d.stores = [
        { id: "d1:a", items: { "repo.summary": ["example/ai-summaries"] }, derivedFrom: ["d1:b"] },
        { id: "d1:b", items: { "repo.summary": ["example/ai-summaries"] }, derivedFrom: ["d1:c"] },
        { id: "d1:c", items: { "repo.summary": ["example/ai-summaries"] }, derivedFrom: ["d1:a"] },
      ];
    });
    expect(codes(input).errors).toEqual([
      "derivation_cycle",
      "derivation_cycle",
      "derivation_cycle",
    ]);
  });

  test("lowering processors must be unique", () => {
    const input = changed((d) =>
      d.lowering.push({ ...(d.lowering[0] ?? { processor: "", to: "", reason: "" }) }),
    );
    expect(codes(input).errors).toEqual(["duplicate_lowering"]);
  });

  test("features are unique and name declared purposes", () => {
    const input = changed((d) => {
      d.features = [
        { id: "summaries", purposes: ["example/ai-summaries"] },
        { id: "summaries", purposes: ["example/missing"] },
      ];
    });
    expect(codes(input).errors).toEqual(["duplicate_feature", "unknown_purpose"]);
  });

  test("storePurposes collects the purposes of all items", () => {
    const store = manifest((d) => {
      d.purposes.push(second);
      d.stores = [
        {
          id: "d1:x",
          items: {
            "repo.summary": ["example/ai-summaries"],
            "contact.email": ["example/billing", "example/ai-summaries"],
          },
        },
      ];
    }).stores[0];
    expect(store && [...storePurposes(store)].toSorted()).toEqual([
      "example/ai-summaries",
      "example/billing",
    ]);
  });

  test("rejects what is not an object", () => {
    expect(codes(null).errors).toEqual(["schema"]);
    expect(codes("manifest").errors).toEqual(["schema"]);
  });
});

describe("retention (legal rule R3)", () => {
  test("a purpose that stores data without a retention is flagged", () => {
    const stored = changed((d) => {
      const purpose = d.purposes[0];
      if (!purpose) throw new Error("the fixture declares no purpose");
      delete purpose.retention;
      purpose.data = { "contact.email": ["store"] };
      d.stores = [];
    });
    expect(codes(stored)).toEqual({ errors: [], warnings: ["stored_without_retention"] });

    // Also when only a store says so.
    const kept = changed((d) => {
      const purpose = d.purposes[0];
      if (!purpose) throw new Error("the fixture declares no purpose");
      delete purpose.retention;
      purpose.data = { "contact.email": ["use"] };
      d.stores = [{ id: "d1:users", items: { "contact.email": [purpose.id] } }];
    });
    expect(codes(kept).warnings).toContain("stored_without_retention");
  });
});
