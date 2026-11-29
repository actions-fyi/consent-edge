import { expect, test } from "vitest";
import { isLabelled, Labelled, REDACTED, type Label } from "../src/index.ts";
import { reveal, seal } from "../src/labelled.ts";
import { logLine } from "../src/log.ts";

const label: Label = Object.freeze({
  class: "personal",
  owner: "person",
  subjects: ["person:example/1"],
  categories: ["contact.email"],
  purposes: ["example/newsletter"],
  sources: ["d1:users"],
  lineage: [],
});
const SECRET = "ada@example.test";
const value = seal<string, "example/newsletter">(SECRET, label);

test("the raw value is not reachable from outside", () => {
  expect(Object.keys(value)).toEqual(["label"]);
  expect(Object.getOwnPropertyNames(value)).toEqual(["label"]);
  expect(Reflect.ownKeys(value)).toEqual(["label"]);
  expect(Object.values(value)).not.toContain(SECRET);
  expect({ ...value }).toEqual({ label });
  expect((value as unknown as Record<string, unknown>)["value"]).toBeUndefined();
  expect((value as unknown as Record<string, unknown>)["#value"]).toBeUndefined();
});

test("it serialises and prints as [labelled]", () => {
  expect(JSON.stringify(value)).toBe(`"${REDACTED}"`);
  expect(JSON.stringify({ user: { email: value } })).toBe('{"user":{"email":"[labelled]"}}');
  expect(String(value)).toBe(REDACTED);
  expect(`to ${value}`).toBe("to [labelled]");
  expect(value + "").toBe(REDACTED);
});

test("a structured clone carries the label and not the value", () => {
  const clone = structuredClone(value) as unknown;
  expect(isLabelled(clone)).toBe(false);
  expect(JSON.stringify(clone)).not.toContain(SECRET);
  expect(clone).toEqual({ label });
});

test("it is frozen, and cannot be constructed or subclassed into a reader", () => {
  expect(Object.isFrozen(value)).toBe(true);
  const construct = Labelled as unknown as new (...args: unknown[]) => unknown;
  expect(() => new construct(Symbol("seal"), "x", label)).toThrow(TypeError);
  expect(() => new construct("x", label)).toThrow(TypeError);
  expect(isLabelled(value)).toBe(true);
  expect(isLabelled({ label })).toBe(false);
});

test("only the framework's own functions seal and reveal", async () => {
  expect(reveal(value)).toBe(SECRET);
  const entry: Record<string, unknown> = await import("../src/index.ts");
  const read: Record<string, unknown> = await import("../src/read.ts");
  for (const name of ["seal", "reveal", "wrap", "unwrap"]) {
    expect(entry[name]).toBeUndefined();
    expect(read[name]).toBeUndefined();
  }
});

test("the log sink prints labelled values as [labelled], at any depth", () => {
  const line = logLine("newsletter.sent", { email: value, nested: { list: [value, 1] }, ok: true });
  expect(line).not.toContain(SECRET);
  expect(JSON.parse(line)).toEqual({
    event: "newsletter.sent",
    email: REDACTED,
    nested: { list: [REDACTED, 1] },
    ok: true,
  });
});

test("a log event is a name, not free text", () => {
  expect(() => logLine("User ada@example.test signed up")).toThrow(/lowercase name/);
});
