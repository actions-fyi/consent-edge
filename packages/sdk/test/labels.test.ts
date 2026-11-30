import { expect, test } from "vitest";
import { combine, field, isLabelled, isRefused, Labelled, Refused } from "../src/index.ts";
import { reveal, seal } from "../src/labelled.ts";

test("a labelled value keeps its content out of reach", () => {
  const secret = seal({ email: "a@example.test" }, ["account"]);
  expect(isLabelled(secret)).toBe(true);
  expect(secret.labels).toEqual(["account"]);
  expect(JSON.stringify(secret)).toBe('"[labelled account]"');
  expect(JSON.stringify({ nested: [secret] })).toBe('{"nested":["[labelled account]"]}');
  expect(`${secret}`).toBe("[labelled account]");
  expect(Object.keys(secret)).toEqual(["labels"]);
  expect({ ...secret }).toEqual({ labels: ["account"] });
  expect(Object.isFrozen(secret)).toBe(true);
  // A clone carries the labels and nothing else.
  expect(structuredClone(secret)).toEqual({ labels: ["account"] });
  expect(isLabelled(structuredClone(secret))).toBe(false);
  expect(reveal(secret)).toEqual({ email: "a@example.test" });
});

test("labels are a sorted set", () => {
  expect(seal(1, ["newsletter", "account", "newsletter"]).labels).toEqual([
    "account",
    "newsletter",
  ]);
  expect(Object.isFrozen(seal(1, ["a"]).labels)).toBe(true);
});

test("only the SDK makes labelled values", () => {
  expect(() => new Labelled(Symbol("guess"), "x", ["account"])).toThrow(TypeError);
});

test("combine joins the labels of every part", () => {
  const user = seal({ email: "a@example.test" }, ["account"]);
  const edition = seal({ title: "May" }, ["catalogue"]);
  const both = combine({ user, edition, plain: 5 });
  expect(both.labels).toEqual(["account", "catalogue"]);
  expect(reveal(both)).toEqual({
    user: { email: "a@example.test" },
    edition: { title: "May" },
    plain: 5,
  });

  const list = combine([user, edition]);
  expect(list.labels).toEqual(["account", "catalogue"]);
  expect(reveal(list)).toEqual([{ email: "a@example.test" }, { title: "May" }]);

  expect(combine([]).labels).toEqual([]);
});

test("a part of a labelled value keeps the labels of the whole", () => {
  const row = seal({ email: "a@example.test", day: "mon" }, ["account", "newsletter"]);
  const email = field(row, "email");
  expect(email.labels).toEqual(["account", "newsletter"]);
  expect(reveal(email)).toBe("a@example.test");
});

test("a refusal is a frozen value that says why", () => {
  const refused = new Refused("newsletter", "dependency_not_entitled", "account");
  expect(isRefused(refused)).toBe(true);
  expect(isRefused({ declaration: "newsletter", reason: "consent_missing" })).toBe(false);
  expect({ ...refused }).toEqual({
    declaration: "newsletter",
    reason: "dependency_not_entitled",
    dependency: "account",
  });
  expect(Object.isFrozen(refused)).toBe(true);
});
