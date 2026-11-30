import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  canTransition,
  compareDeclarations,
  comparePolicies,
  compareTiers,
  isDueToComeIntoForce,
  isNewPolicyContent,
  maxTier,
  missingVariables,
  nextPolicyVersionNumber,
  POLICY_SOURCES,
  POLICY_VERSION_STATES,
  PolicyVersionSchema,
  policyHashes,
  policyVariables,
  snapshotDeclarations,
  tierAtLeast,
  type PolicyComparison,
  type PolicyVersionState,
} from "../src/index.ts";
import { EXAMPLE_PRIVACY_MD, examplePolicy, h, policyOf, snapshots } from "./fixtures.ts";

const REQUIRED = "id: r\noptional: false\nowner: person\nretention: P90D";
const OPTIONAL = "id: o\noptional: true\nowner: person\ncategory: marketing\nretention: P90D";

async function compare(
  before: readonly string[] | null,
  after: readonly string[],
  history?: Record<string, number>,
): Promise<PolicyComparison> {
  return compareDeclarations(
    before ? await snapshots(policyOf(before)) : null,
    await snapshots(policyOf(after)),
    { history },
  );
}

function summary(result: PolicyComparison): string[] {
  return result.reasons.map(
    (reason) =>
      `${reason.declaration}:${reason.tier}:${reason.code}${reason.subject === undefined ? "" : `:${reason.subject}`}`,
  );
}

describe("tiers (§5)", () => {
  test("order", () => {
    expect(compareTiers("editorial", "additive")).toBeLessThan(0);
    expect(compareTiers("breaking", "additive")).toBeGreaterThan(0);
    expect(maxTier([])).toBe("editorial");
    expect(maxTier(["additive", "breaking", "editorial"])).toBe("breaking");
    expect(tierAtLeast("additive", "additive")).toBe(true);
    expect(tierAtLeast("editorial", "additive")).toBe(false);
  });
});

describe("compareDeclarations (§5)", () => {
  test("nothing changed", async () => {
    const result = await compare([REQUIRED, OPTIONAL], [OPTIONAL, REQUIRED]);
    expect(result).toMatchObject({
      tier: "editorial",
      changed: false,
      reasons: [],
      errors: [],
      askAgain: [],
      notice: false,
    });
    expect(result.declarations).toEqual([
      { declaration: "o", optional: true, status: "unchanged", change: "unchanged", reasons: [] },
      { declaration: "r", optional: false, status: "unchanged", change: "unchanged", reasons: [] },
    ]);
  });

  test("the first policy: every declaration is added", async () => {
    const result = await compare(null, [REQUIRED, OPTIONAL]);
    expect(summary(result)).toEqual([
      "o:additive:declaration_added",
      "r:additive:declaration_added",
    ]);
    expect(result.tier).toBe("additive");
    expect(result.askAgain).toEqual([]);
  });

  test.each<[string, string, string]>([
    ["a recipient", "recipients: vendor", "recipient_added:vendor"],
    ["a host", "hosts: *.vendor.test", "host_added:*.vendor.test"],
    ["a script source", "scripts: cdn.vendor.test", "script_pattern_added:cdn.vendor.test"],
    ["a data item", "data: usage.clicks = collect", "data_item_added:usage.clicks"],
    ["a cookie pattern", "cookies: _v_*", "cookie_pattern_added:_v_*"],
    ["a storage pattern", "storage: v.*", "storage_pattern_added:v.*"],
  ])(
    "adding %s is additive when required and breaking when optional",
    async (_name, line, reason) => {
      const required = await compare([REQUIRED], [`${REQUIRED}\n${line}`]);
      expect(summary(required)).toEqual([`r:additive:${reason}`]);
      expect(required.errors).toEqual([]);
      expect(required.askAgain).toEqual([]);
      expect(required.notice).toBe(true);

      const optional = await compare([OPTIONAL], [`${OPTIONAL}\n${line}`]);
      expect(summary(optional)).toEqual([`o:breaking:${reason}`]);
      expect(optional.errors.map((error) => error.code)).toEqual(["breaking_without_revision"]);

      const raised = await compare([OPTIONAL], [`${OPTIONAL}\n${line}\nrevision: 2`]);
      expect(summary(raised)).toEqual([`o:breaking:revision_raised`, `o:breaking:${reason}`]);
      expect(raised.errors).toEqual([]);
      expect(raised.askAgain).toEqual(["o"]);
    },
  );

  test("an added operation on a known data item", async () => {
    const result = await compare(
      [`${REQUIRED}\ndata: a.b = collect`],
      [`${REQUIRED}\ndata: a.b = collect, share`],
    );
    expect(summary(result)).toEqual(["r:additive:operation_added:a.b:share"]);
  });

  test("a wider jurisdiction widens; a narrower one narrows", async () => {
    const eu = `${OPTIONAL}\njurisdiction: EU`;
    expect(summary(await compare([eu], [`${OPTIONAL}\njurisdiction: EU, US-CA`]))).toEqual([
      "o:breaking:jurisdiction_widened",
    ]);
    expect(summary(await compare([eu], [OPTIONAL]))).toEqual(["o:breaking:jurisdiction_widened"]);
    expect(summary(await compare([OPTIONAL], [eu]))).toEqual(["o:editorial:declaration_narrowed"]);
    expect(summary(await compare([eu], [`${OPTIONAL}\njurisdiction: DE`]))).toEqual([
      "o:editorial:declaration_narrowed",
    ]);
    expect(
      summary(await compare([`${REQUIRED}\njurisdiction: DE`], [`${REQUIRED}\njurisdiction: EEA`])),
    ).toEqual(["r:additive:jurisdiction_widened"]);
  });

  test("always breaking: owner, optional made required, longer retention", async () => {
    expect(
      summary(
        await compare([REQUIRED], [REQUIRED.replace("owner: person", "owner: organisation")]),
      ),
    ).toEqual(["r:breaking:owner_changed"]);
    expect(
      summary(
        await compare(
          [OPTIONAL],
          ["id: o\noptional: false\nowner: person\ncategory: marketing\nretention: P90D"],
        ),
      ),
    ).toEqual(["o:breaking:optional_made_required"]);
    expect(summary(await compare([REQUIRED], [REQUIRED.replace("P90D", "P91D")]))).toEqual([
      "r:breaking:retention_lengthened",
    ]);
    expect(summary(await compare([REQUIRED], ["id: r\noptional: false\nowner: person"]))).toEqual([
      "r:breaking:retention_lengthened",
    ]);
  });

  test("editorial: text, narrowing, details, removal", async () => {
    const before = await snapshots(policyOf([REQUIRED]));
    const text = before.map((entry) => ({ ...entry, block: h("1") }));
    expect(summary(compareDeclarations(before, text))).toEqual(["r:editorial:text_changed"]);
    expect(summary(await compare([REQUIRED], [REQUIRED.replace("P90D", "P30D")]))).toEqual([
      "r:editorial:declaration_narrowed",
    ]);
    expect(summary(await compare([REQUIRED], [REQUIRED.replace("P90D", "P3M")]))).toEqual([
      "r:editorial:declaration_detail_changed",
    ]);
    expect(
      summary(await compare([`${REQUIRED}\ncookies: a, b`], [`${REQUIRED}\ncookies: a`])),
    ).toEqual(["r:editorial:declaration_narrowed"]);
    const removed = await compare([REQUIRED, OPTIONAL], [REQUIRED]);
    expect(summary(removed)).toEqual(["o:editorial:declaration_removed"]);
    expect(removed.declarations[0]).toMatchObject({ status: "removed", optional: true });
    expect(removed.notice).toBe(false);
  });

  test("a change of category is additive", async () => {
    expect(
      summary(await compare([OPTIONAL], [OPTIONAL.replace("marketing", "measurement")])),
    ).toEqual(["o:additive:category_changed"]);
  });

  test("a revision raised without a breaking change is a new revision, with a note", async () => {
    const raised = await compare([OPTIONAL], [`${OPTIONAL}\nrevision: 2`]);
    expect(raised.errors).toEqual([]);
    expect(summary(raised)).toEqual(["o:breaking:revision_raised"]);
    expect(raised.tier).toBe("breaking");
    expect(raised.askAgain).toEqual(["o"]);
    expect(raised.notes).toEqual([
      {
        code: "revision_raised_without_breaking_change",
        declaration: "o",
        message: expect.stringContaining("Revision of o was raised"),
      },
    ]);

    const required = await compare([REQUIRED], [`${REQUIRED}\nrevision: 2`]);
    expect(required.errors).toEqual([]);
    expect(required.notes.map((note) => note.code)).toEqual([
      "revision_raised_without_breaking_change",
    ]);
    expect(required.askAgain).toEqual([]);
  });

  test("a revision raised with a breaking change has no note", async () => {
    const raised = await compare([OPTIONAL], [`${OPTIONAL}\nhosts: new.example\nrevision: 2`]);
    expect(raised.errors).toEqual([]);
    expect(raised.notes).toEqual([]);
  });

  test("a revision never decreases", async () => {
    const lowered = await compare([`${OPTIONAL}\nrevision: 3`], [`${OPTIONAL}\nrevision: 2`]);
    expect(lowered.errors.map((error) => error.code)).toEqual(["revision_decreased"]);
    expect(lowered.notes).toEqual([]);
  });

  test("a declaration that comes back must start above every revision it had", async () => {
    const back = await compare([REQUIRED], [REQUIRED, `${OPTIONAL}\nrevision: 2`], { o: 2 });
    expect(summary(back)).toEqual(["o:breaking:declaration_readded"]);
    expect(back.errors.map((error) => error.code)).toEqual(["revision_not_above_history"]);
    const above = await compare([REQUIRED], [REQUIRED, `${OPTIONAL}\nrevision: 3`], { o: 2 });
    expect(above.errors).toEqual([]);
    expect(above.askAgain).toEqual(["o"]);
  });
});

describe("comparePolicies (§5)", () => {
  test("the same policy", async () => {
    const result = await comparePolicies(examplePolicy(), examplePolicy());
    expect(result).toMatchObject({ changed: false, text: "unchanged", tier: "editorial" });
  });

  test("free text, order and labels are editorial", async () => {
    for (const source of [
      EXAMPLE_PRIVACY_MD.replace("Example Ltd", "Example GmbH"),
      EXAMPLE_PRIVACY_MD.replace('"Performance"', '"Speed"'),
      EXAMPLE_PRIVACY_MD.replace("locale: en", "locale: en-GB"),
    ]) {
      const result = await comparePolicies(examplePolicy(), examplePolicy(source));
      expect(result).toMatchObject({
        changed: true,
        text: "editorial",
        tier: "editorial",
        reasons: [],
      });
    }
  });

  test("the text of a block is that declaration's editorial change", async () => {
    const result = await comparePolicies(
      examplePolicy(),
      examplePolicy(EXAMPLE_PRIVACY_MD.replace("which pages are used", "which pages are popular")),
    );
    expect(summary(result)).toEqual(["performance-tracking:editorial:text_changed"]);
    expect(result.text).toBe("unchanged");
    expect(result.declarations.map((change) => change.change)).toEqual(["unchanged", "editorial"]);
  });

  test("an added category that now behaves like another base is additive", async () => {
    const result = await comparePolicies(
      examplePolicy(),
      examplePolicy(EXAMPLE_PRIVACY_MD.replace("= measurement", "= marketing")),
    );
    expect(summary(result)).toEqual(["performance-tracking:additive:category_changed"]);
    expect(result).toMatchObject({ tier: "additive", notice: true, changed: true });
  });

  test("the first policy, and a policy of another app", async () => {
    const first = await comparePolicies(null, examplePolicy());
    expect(first.tier).toBe("additive");
    const other = await comparePolicies(
      examplePolicy(),
      examplePolicy(EXAMPLE_PRIVACY_MD.replace("app: example", "app: other")),
    );
    expect(other.errors.map((error) => error.code)).toEqual(["app_mismatch"]);
  });
});

describe("policy versions (§6)", () => {
  async function version(state: PolicyVersionState = "pending") {
    const policy = examplePolicy();
    return {
      v: 0,
      app: policy.app,
      number: 3,
      source: "served",
      locale: policy.locale,
      root: (await policyHashes(policy)).root,
      categories: policy.categories,
      declarations: await snapshotDeclarations(policy),
      ownSection: 1,
      variables: null,
      state,
      tier: "additive",
      comparedWith: 2,
      createdAt: "2026-11-28T17:00:00.000Z",
      approvedAt: null,
      effectiveAt: null,
    };
  }

  test("a version records its source, hashes, number and the approved variable values", async () => {
    const pending = await version();
    expect(v.is(PolicyVersionSchema, pending)).toBe(true);
    const approved = {
      ...pending,
      source: "authored",
      state: "approved",
      variables: { "contact.name": "Ada", "contact.email": "ada@example.org" },
      approvedAt: "2026-11-29T09:00:00.000Z",
      effectiveAt: "2026-12-01T00:00:00.000Z",
    };
    expect(v.is(PolicyVersionSchema, approved)).toBe(true);
    expect(v.is(PolicyVersionSchema, { ...pending, source: "pushed" })).toBe(false);
    expect(v.is(PolicyVersionSchema, { ...pending, number: 0 })).toBe(false);
    expect(v.is(PolicyVersionSchema, { ...pending, variables: { "Bad Name": "x" } })).toBe(false);
    expect(POLICY_SOURCES).toEqual(["served", "authored"]);
  });

  test("numbers are given automatically, per app, from 1", () => {
    expect(nextPolicyVersionNumber(null)).toBe(1);
    expect(nextPolicyVersionNumber(undefined)).toBe(1);
    expect(nextPolicyVersionNumber({ number: 7 })).toBe(8);
  });

  test("content is a new version when it is not the latest one", () => {
    expect(isNewPolicyContent(null, h("1"))).toBe(true);
    expect(isNewPolicyContent({ root: h("1") }, h("1"))).toBe(false);
    expect(isNewPolicyContent({ root: h("1") }, h("2"))).toBe(true);
  });

  test("the lifecycle", () => {
    expect(POLICY_VERSION_STATES).toEqual([
      "pending",
      "approved",
      "in_force",
      "rejected",
      "superseded",
    ]);
    const allowed = POLICY_VERSION_STATES.flatMap((from) =>
      POLICY_VERSION_STATES.filter((to) => canTransition(from, to)).map((to) => `${from}>${to}`),
    );
    expect(allowed).toEqual([
      "pending>approved",
      "pending>rejected",
      "pending>superseded",
      "approved>in_force",
      "approved>rejected",
      "approved>superseded",
      "in_force>superseded",
    ]);
  });

  test("an approved version comes into force at its time", () => {
    const at = "2026-12-01T00:00:00.000Z";
    expect(isDueToComeIntoForce("approved", at, Date.parse(at))).toBe(true);
    expect(isDueToComeIntoForce("approved", at, Date.parse(at) - 1)).toBe(false);
    expect(isDueToComeIntoForce("pending", at, Date.parse(at))).toBe(false);
    expect(isDueToComeIntoForce("approved", null)).toBe(false);
  });

  test("an approval needs a value for every variable the policy uses", () => {
    const used = policyVariables(examplePolicy());
    expect(missingVariables(used, {})).toEqual(["contact.email", "contact.name"]);
    expect(missingVariables(used, { "contact.name": "Ada", "contact.email": "" })).toEqual([]);
  });
});
