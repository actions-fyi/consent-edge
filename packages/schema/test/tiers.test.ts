import { describe, expect, test } from "vitest";
import {
  compareTiers,
  computeMinimumTier,
  maxTier,
  tierAtLeast,
  type ManifestInput,
  type TierResult,
} from "../src/index.ts";
import { firstPurpose, h, manifest } from "./fixtures.ts";

type Change = (draft: ManifestInput) => void;

/** A base purpose with the instrument `consent`, to test the rows that depend on it. */
const asConsent: Change = (d) => void (firstPurpose(d).instrument = "consent");

/** Compares the example manifest (after `before`) with the same manifest after `after` as well. */
function tier(after: Change, before: Change = () => {}): TierResult {
  return computeMinimumTier(
    manifest(before),
    manifest((draft) => {
      before(draft);
      after(draft);
    }),
  );
}

function reasonCodes(result: TierResult): string[] {
  return result.reasons.map((reason) => `${reason.tier}:${reason.code}`);
}

const raise: Change = (d) => void (firstPurpose(d).revision += 1);

describe("tier order (§4)", () => {
  test("editorial < additive < breaking", () => {
    expect(compareTiers("editorial", "additive")).toBeLessThan(0);
    expect(compareTiers("additive", "breaking")).toBeLessThan(0);
    expect(compareTiers("breaking", "breaking")).toBe(0);
    expect(maxTier([])).toBe("editorial");
    expect(maxTier(["additive", "editorial"])).toBe("additive");
    expect(maxTier(["additive", "breaking", "editorial"])).toBe("breaking");
  });

  test("the check fails if the declared tier is below the minimum", () => {
    expect(tierAtLeast("editorial", "additive")).toBe(false);
    expect(tierAtLeast("additive", "additive")).toBe(true);
    expect(tierAtLeast("breaking", "additive")).toBe(true);
    expect(tierAtLeast("additive", "breaking")).toBe(false);
  });
});

describe("computeMinimumTier: row 1, editorial", () => {
  test("nothing changed", () => {
    const result = tier(() => {});
    expect(result).toEqual({
      tier: "editorial",
      purposes: [],
      reasons: [],
      errors: [],
      review: { loweringProcessors: [] },
    });
  });

  test("only the commit changed", () => {
    expect(tier((d) => void (d.commit = "abcdef0")).reasons).toEqual([]);
  });

  test("only section text changed, revision unchanged", () => {
    const result = tier(
      (d) => void (firstPurpose(d).section = { path: "sections/ai-summaries.md", hash: h("2") }),
    );
    expect(result.tier).toBe("editorial");
    expect(result.errors).toEqual([]);
    expect(result.purposes).toEqual([
      {
        purpose: "example/ai-summaries",
        tier: "editorial",
        reasons: [
          { tier: "editorial", code: "section_text_changed", purpose: "example/ai-summaries" },
        ],
      },
    ]);
  });

  test("section text changed on a consent purpose is still editorial", () => {
    const result = tier(
      (d) => void (firstPurpose(d).section = { path: "sections/ai-summaries.md", hash: h("2") }),
      asConsent,
    );
    expect(result.tier).toBe("editorial");
  });
});

describe("computeMinimumTier: row 2, additive", () => {
  const newPurpose: Change = (d) =>
    void d.purposes.push({
      id: "example/newsletter",
      class: "personal",
      owner: "person",
      instrument: "consent",
      optional: true,
      revision: 1,
      data: { "contact.email": ["use"] },
      recipients: [],
    });

  test("new purpose", () => {
    const result = tier(newPurpose);
    expect(result.tier).toBe("additive");
    expect(reasonCodes(result)).toEqual(["additive:purpose_added"]);
    expect(result.purposes[0]?.purpose).toBe("example/newsletter");
    expect(result.errors).toEqual([]);
  });

  test("first publication: every purpose is new", () => {
    const result = computeMinimumTier(null, manifest(newPurpose));
    expect(result.tier).toBe("additive");
    expect(reasonCodes(result)).toEqual(["additive:purpose_added", "additive:purpose_added"]);
    expect(result.errors).toEqual([]);
  });

  test("first publication of an empty manifest is editorial", () => {
    const result = computeMinimumTier(
      null,
      manifest((d) => void (d.purposes = [])),
    );
    expect(result.tier).toBe("editorial");
  });

  test("new optional feature", () => {
    const result = tier(
      (d) => void (d.features = [{ id: "summaries", purposes: ["example/ai-summaries"] }]),
    );
    expect(result.tier).toBe("additive");
    expect(result.reasons).toEqual([
      { tier: "additive", code: "feature_added", feature: "summaries" },
    ]);
    expect(result.purposes).toEqual([]);
  });

  test("a feature that needs a further purpose", () => {
    const result = tier(
      (d) => {
        newPurpose(d);
        d.features = [
          { id: "summaries", purposes: ["example/ai-summaries", "example/newsletter"] },
        ];
      },
      (d) => void (d.features = [{ id: "summaries", purposes: ["example/ai-summaries"] }]),
    );
    expect(reasonCodes(result)).toEqual(["additive:purpose_added", "additive:feature_extended"]);
  });

  test("new recipient on a purpose whose instrument is not consent", () => {
    const result = tier((d) => firstPurpose(d).recipients.push("openai"));
    expect(result.tier).toBe("additive");
    expect(result.reasons).toEqual([
      {
        tier: "additive",
        code: "recipient_added",
        purpose: "example/ai-summaries",
        subject: "openai",
      },
    ]);
    expect(result.errors).toEqual([]);
  });

  test("new data item on a purpose whose instrument is not consent", () => {
    const result = tier((d) => void (firstPurpose(d).data["repo.diff"] = ["use"]));
    expect(result.tier).toBe("additive");
    expect(reasonCodes(result)).toEqual(["additive:data_item_added"]);
    expect(result.reasons[0]?.subject).toBe("repo.diff");
  });

  test("new operation on a purpose whose instrument is not consent", () => {
    const result = tier((d) => void (firstPurpose(d).data["repo.summary"] = ["store", "share"]));
    expect(result.tier).toBe("additive");
    expect(reasonCodes(result)).toEqual(["additive:operation_added"]);
    expect(result.reasons[0]?.subject).toBe("repo.summary:share");
  });

  test.each([
    "contract",
    "legitimate_interest",
    "legal_obligation",
    "processor_agreement",
    "confidentiality_terms",
    "source_terms",
  ] as const)("widening a %s purpose is additive", (instrument) => {
    const result = tier(
      (d) => firstPurpose(d).recipients.push("openai"),
      (d) => void (firstPurpose(d).instrument = instrument),
    );
    expect(result.tier).toBe("additive");
  });
});

describe("computeMinimumTier: row 3, breaking", () => {
  test("instrument changed", () => {
    const result = tier((d) => {
      firstPurpose(d).instrument = "legitimate_interest";
      raise(d);
    });
    expect(result.tier).toBe("breaking");
    expect(reasonCodes(result)).toEqual([
      "breaking:instrument_changed",
      "breaking:revision_raised",
    ]);
    expect(result.errors).toEqual([]);
  });

  test("new recipient on a consent purpose", () => {
    const result = tier((d) => {
      firstPurpose(d).recipients.push("openai");
      raise(d);
    }, asConsent);
    expect(result.tier).toBe("breaking");
    expect(reasonCodes(result)).toContain("breaking:recipient_added");
    expect(result.errors).toEqual([]);
  });

  test("new data item on a consent purpose", () => {
    const result = tier((d) => {
      firstPurpose(d).data["repo.diff"] = ["use"];
      raise(d);
    }, asConsent);
    expect(reasonCodes(result)).toContain("breaking:data_item_added");
    expect(result.tier).toBe("breaking");
  });

  test("new operation on a consent purpose", () => {
    const result = tier((d) => {
      firstPurpose(d).data["repo.summary"] = ["store", "share"];
      raise(d);
    }, asConsent);
    expect(reasonCodes(result)).toContain("breaking:operation_added");
    expect(result.tier).toBe("breaking");
  });

  test("an optional purpose made required", () => {
    const result = tier((d) => {
      firstPurpose(d).optional = false;
      raise(d);
    });
    expect(result.tier).toBe("breaking");
    expect(reasonCodes(result)).toContain("breaking:optional_made_required");
    expect(result.errors).toEqual([]);
  });

  test("retention lengthened", () => {
    const result = tier((d) => {
      firstPurpose(d).retention = "P1Y";
      raise(d);
    });
    expect(result.tier).toBe("breaking");
    expect(reasonCodes(result)).toContain("breaking:retention_lengthened");
    expect(result.errors).toEqual([]);
  });

  test("retention removed counts as lengthened", () => {
    const result = tier((d) => {
      Reflect.deleteProperty(firstPurpose(d), "retention");
      raise(d);
    });
    expect(reasonCodes(result)).toContain("breaking:retention_lengthened");
  });

  test("revision raised", () => {
    const result = tier(raise);
    expect(result.tier).toBe("breaking");
    expect(reasonCodes(result)).toEqual(["breaking:revision_raised"]);
  });

  test("the instrument of the new manifest decides for widening", () => {
    const result = tier((d) => {
      firstPurpose(d).instrument = "consent";
      firstPurpose(d).recipients.push("openai");
      raise(d);
    });
    expect(reasonCodes(result)).toContain("breaking:recipient_added");
  });
});

describe("computeMinimumTier: revision rules (§4; glossary: Revision)", () => {
  test("a breaking change must raise the revision", () => {
    const result = tier((d) => void (firstPurpose(d).optional = false));
    expect(result.tier).toBe("breaking");
    expect(result.errors).toEqual([
      expect.objectContaining({
        code: "breaking_without_revision",
        purpose: "example/ai-summaries",
      }),
    ]);
  });

  test.each<[string, Change, Change?]>([
    ["instrument changed", (d) => void (firstPurpose(d).instrument = "contract")],
    ["retention lengthened", (d) => void (firstPurpose(d).retention = "P91D")],
    ["recipient on consent", (d) => firstPurpose(d).recipients.push("x"), asConsent],
    ["data item on consent", (d) => void (firstPurpose(d).data["a.b"] = ["use"]), asConsent],
    ["operation on consent", (d) => firstPurpose(d).data["repo.summary"]?.push("use"), asConsent],
  ])("breaking without revision: %s", (_name, change, before) => {
    expect(tier(change, before).errors.map((error) => error.code)).toEqual([
      "breaking_without_revision",
    ]);
  });

  test("a revision is raised only by a breaking change", () => {
    const result = tier(raise);
    expect(result.errors).toEqual([
      expect.objectContaining({
        code: "revision_raised_without_breaking_change",
        purpose: "example/ai-summaries",
      }),
    ]);
  });

  test("raising the revision with only editorial or additive changes is an error", () => {
    const result = tier((d) => {
      firstPurpose(d).recipients.push("openai");
      firstPurpose(d).section = { path: "sections/ai-summaries.md", hash: h("2") };
      raise(d);
    });
    expect(result.tier).toBe("breaking");
    expect(result.errors.map((error) => error.code)).toEqual([
      "revision_raised_without_breaking_change",
    ]);
  });

  test("a revision never decreases", () => {
    const result = tier((d) => void (firstPurpose(d).revision = 1));
    expect(result.errors.map((error) => error.code)).toEqual(["revision_decreased"]);
  });

  test("a decreased revision with a breaking change reports both", () => {
    const result = tier((d) => {
      firstPurpose(d).revision = 1;
      firstPurpose(d).optional = false;
    });
    expect(result.errors.map((error) => error.code)).toEqual([
      "revision_decreased",
      "breaking_without_revision",
    ]);
  });

  test("manifests of different apps cannot be compared", () => {
    const result = computeMinimumTier(
      manifest(),
      manifest((d) => {
        d.app = "other";
        d.purposes = [];
        d.stores = [];
      }),
    );
    expect(result.errors.map((error) => error.code)).toEqual(["app_mismatch"]);
  });
});

describe("computeMinimumTier: changes the table does not list", () => {
  test("narrowing is editorial", () => {
    const result = tier((d) => {
      firstPurpose(d).recipients = [];
      firstPurpose(d).data = { "repo.summary": ["store"] };
      firstPurpose(d).retention = "P30D";
    });
    expect(result.tier).toBe("editorial");
    expect(reasonCodes(result)).toEqual(["editorial:declaration_narrowed"]);
    expect(result.errors).toEqual([]);
  });

  test("a required purpose made optional is editorial", () => {
    const result = tier(
      (d) => void (firstPurpose(d).optional = true),
      (d) => void (firstPurpose(d).optional = false),
    );
    expect(reasonCodes(result)).toEqual(["editorial:declaration_narrowed"]);
  });

  test("routes, section path and an equal retention written differently are editorial", () => {
    for (const change of [
      (d: ManifestInput) => void (firstPurpose(d).routes = ["/api/v2/summaries/*"]),
      (d: ManifestInput) =>
        void (firstPurpose(d).section = { path: "sections/renamed.md", hash: h("1") }),
      (d: ManifestInput) =>
        void (firstPurpose(d).section = {
          path: "sections/ai-summaries.md",
          hash: h("1"),
          locale: "de",
        }),
      (d: ManifestInput) => void (firstPurpose(d).retention = "P3M"),
    ]) {
      expect(reasonCodes(tier(change))).toEqual(["editorial:declaration_detail_changed"]);
    }
  });

  test("class or owner changed is breaking", () => {
    expect(reasonCodes(tier((d) => void (firstPurpose(d).class = "personal")))).toEqual([
      "breaking:class_changed",
    ]);
    expect(reasonCodes(tier((d) => void (firstPurpose(d).owner = "person")))).toEqual([
      "breaking:owner_changed",
    ]);
  });

  test("a new cookie is treated like a new data item", () => {
    expect(reasonCodes(tier((d) => void (firstPurpose(d).cookies = ["_s"])))).toEqual([
      "additive:cookie_added",
    ]);
    expect(reasonCodes(tier((d) => void (firstPurpose(d).cookies = ["_s"]), asConsent))).toEqual([
      "breaking:cookie_added",
    ]);
  });

  test("a removed purpose or feature is editorial", () => {
    const result = tier(
      (d) => {
        d.purposes = [];
        d.stores = [];
        d.features = [];
      },
      (d) => void (d.features = [{ id: "f", purposes: ["example/ai-summaries"] }]),
    );
    expect(result.tier).toBe("editorial");
    expect(reasonCodes(result)).toEqual(["editorial:purpose_removed", "editorial:feature_removed"]);
  });

  test("store changes do not move the tier", () => {
    const result = tier((d) => void (d.stores = []));
    expect(result).toMatchObject({ tier: "editorial", reasons: [] });
  });
});

describe("computeMinimumTier: lowering processors (§4)", () => {
  const add: Change = (d) =>
    void d.lowering.push({ processor: "hash.email", to: "pseudonymous", reason: "Salted hash" });

  test("a new lowering processor is always flagged for review", () => {
    const result = tier(add);
    expect(result.review.loweringProcessors).toEqual(["hash.email"]);
    expect(result.tier).toBe("editorial");
  });

  test("on first publication every lowering processor is flagged", () => {
    expect(computeMinimumTier(null, manifest(add)).review.loweringProcessors).toEqual([
      "stats.count-users",
      "hash.email",
    ]);
  });

  test("a processor whose target label changed is flagged; a changed reason is not", () => {
    expect(
      tier((d) => void ((d.lowering[0] ?? { to: "" }).to = "public")).review.loweringProcessors,
    ).toEqual(["stats.count-users"]);
    expect(
      tier((d) => void ((d.lowering[0] ?? { reason: "" }).reason = "Reworded")).review
        .loweringProcessors,
    ).toEqual([]);
  });

  test("a removed processor is not flagged", () => {
    expect(tier((d) => void (d.lowering = [])).review.loweringProcessors).toEqual([]);
  });
});

describe("computeMinimumTier: several purposes", () => {
  test("the overall tier is the heaviest, and each purpose keeps its own", () => {
    const before: Change = (d) =>
      void d.purposes.push({
        id: "example/newsletter",
        class: "personal",
        owner: "person",
        instrument: "consent",
        optional: true,
        revision: 1,
        data: { "contact.email": ["use"] },
        recipients: [],
      });
    const result = tier((d) => {
      firstPurpose(d).recipients.push("openai");
      const newsletter = d.purposes[1];
      if (newsletter) {
        newsletter.recipients.push("mailer");
        newsletter.revision = 2;
      }
    }, before);
    expect(result.tier).toBe("breaking");
    expect(result.purposes.map((entry) => [entry.purpose, entry.tier])).toEqual([
      ["example/ai-summaries", "additive"],
      ["example/newsletter", "breaking"],
    ]);
    expect(result.errors).toEqual([]);
  });
});
