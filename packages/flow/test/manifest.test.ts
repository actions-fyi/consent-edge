import { validateManifest } from "@consentedge/schema";
import { expect, test } from "vitest";
import { indexManifest } from "../src/manifest-index.ts";
import { manifest } from "../example/src/manifest.ts";
// oxlint-disable-next-line import/default -- Vite gives the file's text as the default export
import converted from "../example/src/newsletter.ts?raw";
// oxlint-disable-next-line import/default
import processors from "../example/src/processors.ts?raw";

test("the example's manifest constant is a valid manifest with thirty purposes", () => {
  const result = validateManifest(structuredClone(manifest));
  expect(result.ok).toBe(true);
  expect(manifest.purposes).toHaveLength(30);
  expect(new Set(manifest.purposes.map((purpose) => purpose.id)).size).toBe(30);
});

test("the index answers what the types answer", () => {
  const index = indexManifest(manifest);
  expect(index.app).toBe("example");
  expect(index.hasPurpose("example/newsletter")).toBe(true);
  expect(index.hasPurpose("example/marketing")).toBe(false);
  expect(index.purposeHasItem("example/newsletter", "newsletter.draft")).toBe(true);
  expect(index.purposeHasItem("example/usage-stats", "contact.email")).toBe(false);
  expect(index.purposeHasItem("example/newsletter", "toString")).toBe(false);
  expect(index.purposeHasRecipient("example/newsletter", "mailer")).toBe(true);
  expect(index.purposeHasRecipient("example/billing", "mailer")).toBe(false);
  expect(index.subjectKey("d1:users")).toBe("id");
  expect(index.subjectKey("kv:stats")).toBeUndefined();
  expect(index.storeItem("d1:users", "contact.email").purposes).toHaveLength(10);
  expect(index.storeItem("d1:users", "profile.locale")).toMatchObject({
    class: "personal",
    owner: "person",
  });
  expect(index.storeAll("d1:users")).toMatchObject({ items: ["contact.email", "profile.locale"] });
  expect(index.storeAll("d1:users").purposes).toHaveLength(30);
  expect(index.collectedItem("newsletter.edition").purposes).toEqual(["example/newsletter"]);
  expect(index.lowering("stats.locales")).toBe("aggregate");
  expect(index.lowering("stats.other")).toBeUndefined();
  expect(() => index.subjectKey("d1:orders")).toThrow(/no store d1:orders/);
  expect(() => index.storeItem("d1:users", "contact.phone")).toThrow(/no item contact.phone/);
  expect(() => index.collectedItem("newsletter.draft")).toThrow(/No purpose collects/);
});

test("adoption: the converted routes and processors never name env, a binding or fetch", () => {
  for (const text of [converted, processors]) {
    const source = text.replaceAll(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(source).not.toMatch(/\benv\b/);
    expect(source).not.toMatch(/\b(DB|JOBS|STATS)\b/);
    expect(source).not.toMatch(/(?<!ctx\.)\bfetch\(/);
  }
});
