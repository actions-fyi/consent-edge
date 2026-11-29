import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  canTransition,
  hashCanonical,
  isDueForPublication,
  POLICY_VERSION_STATES,
  policyVersionId,
  PolicyVersionSchema,
  type PolicyVersionInput,
} from "../src/index.ts";
import { h } from "./fixtures.ts";

function example(): PolicyVersionInput {
  return {
    v: 0,
    document: "privacy_notice",
    locale: "de",
    region: "EU",
    sections: [h("a"), h("1"), h("c")],
    manifest: h("7"),
    catalogue: "3a9f0c1",
    effectiveAt: "2026-12-15T00:00:00.000Z",
  };
}

describe("policy version schema (§5)", () => {
  test("accepts the example of the specification", () => {
    expect(v.is(PolicyVersionSchema, example())).toBe(true);
  });

  test("the catalogue commit is optional", () => {
    const { catalogue: _catalogue, ...rest } = example();
    expect(v.is(PolicyVersionSchema, rest)).toBe(true);
  });

  test.each<[string, Partial<Record<keyof PolicyVersionInput, unknown>> & Record<string, unknown>]>(
    [
      ["unknown version", { v: 1 }],
      ["unknown member", { title: "Datenschutz" }],
      ["bad document", { document: "Privacy Notice" }],
      ["bad locale", { locale: "DE" }],
      ["bad region", { region: "Europe" }],
      ["no sections", { sections: [] }],
      ["bad section hash", { sections: ["sha256:aa01"] }],
      ["bad manifest hash", { manifest: "77e0" }],
      ["bad catalogue commit", { catalogue: "main" }],
      ["timestamp without milliseconds", { effectiveAt: "2026-12-15T00:00:00Z" }],
    ],
  )("rejects: %s", (_name, change) => {
    expect(v.is(PolicyVersionSchema, { ...example(), ...change })).toBe(false);
  });
});

describe("policyVersionId (§5)", () => {
  test("is the hash of the object (fixed vector)", async () => {
    expect(await policyVersionId(example())).toBe(
      "sha256:bf8864bbca1e5362be9b8ecb7f537fa5abc36eeb6d2abc43e9f34d26e9d400b4",
    );
    expect(await policyVersionId(example())).toBe(await hashCanonical(example()));
  });

  test("the order of sections matters; the order of keys does not", async () => {
    const reordered = { ...example(), sections: [h("1"), h("a"), h("c")] };
    expect(await policyVersionId(reordered)).not.toBe(await policyVersionId(example()));
    const reversedKeys = Object.fromEntries(Object.entries(example()).toReversed());
    expect(await policyVersionId(reversedKeys as PolicyVersionInput)).toBe(
      await policyVersionId(example()),
    );
  });

  test("locale, region and effective date are part of the identity", async () => {
    const base = await policyVersionId(example());
    expect(await policyVersionId({ ...example(), locale: "en" })).not.toBe(base);
    expect(await policyVersionId({ ...example(), region: "CH" })).not.toBe(base);
    expect(
      await policyVersionId({ ...example(), effectiveAt: "2026-12-16T00:00:00.000Z" }),
    ).not.toBe(base);
  });
});

describe("lifecycle (§5)", () => {
  const allowed = new Set(["pending>approved", "pending>rejected", "approved>published"]);

  test("exactly pending → approved → published and pending → rejected", () => {
    for (const from of POLICY_VERSION_STATES) {
      for (const to of POLICY_VERSION_STATES) {
        expect(canTransition(from, to), `${from} → ${to}`).toBe(allowed.has(`${from}>${to}`));
      }
    }
  });

  test("a published version never changes", () => {
    for (const to of POLICY_VERSION_STATES) expect(canTransition("published", to)).toBe(false);
  });

  test("an approved version is due at effectiveAt", () => {
    const at = "2026-12-15T00:00:00.000Z";
    expect(isDueForPublication("approved", at, Date.parse(at) - 1)).toBe(false);
    expect(isDueForPublication("approved", at, Date.parse(at))).toBe(true);
    expect(isDueForPublication("approved", at, new Date("2027-01-01T00:00:00.000Z"))).toBe(true);
    expect(isDueForPublication("pending", at, Date.parse(at) + 1)).toBe(false);
    expect(isDueForPublication("published", at, Date.parse(at) + 1)).toBe(false);
    expect(isDueForPublication("rejected", at, Date.parse(at) + 1)).toBe(false);
  });
});
