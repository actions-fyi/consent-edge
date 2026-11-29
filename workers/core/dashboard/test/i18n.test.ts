import { expect, test } from "vitest";
import { formatDate, localInputToTimestamp, shortHash } from "../src/shared/i18n/format.ts";
import { de } from "../src/shared/i18n/messages.de.ts";
import { en } from "../src/shared/i18n/messages.en.ts";
import {
  CATALOGUES,
  fill,
  isMessageKey,
  label,
  LOCALES,
  pickLocale,
  placeholders,
  translate,
  type MessageKey,
} from "../src/shared/i18n/translate.ts";

const keys = Object.keys(en) as MessageKey[];

test("both catalogues have the same keys", () => {
  expect(Object.keys(de).toSorted()).toEqual(Object.keys(en).toSorted());
  expect(Object.keys(CATALOGUES).toSorted()).toEqual([...LOCALES].toSorted());
});

test("no message is empty, and translations use the same placeholders", () => {
  for (const key of keys) {
    expect(en[key].trim(), key).not.toBe("");
    expect(de[key].trim(), key).not.toBe("");
    expect(placeholders(de[key]), key).toEqual(placeholders(en[key]));
  }
});

test("nobody is asked to agree to the privacy notice", () => {
  // Legal rule N2: the notice is shown, and that is recorded. The words of acceptance belong to
  // terms and agreements only.
  for (const catalogue of [en, de]) {
    for (const key of keys.filter((name) => name.startsWith("user.documents.notice"))) {
      expect(catalogue[key], key).not.toMatch(/\b(agree|i accept|zustimm|einverstanden)/i);
    }
  }
  expect(en["user.documents.notice_info"]).toContain("nothing to accept");
  expect(de["user.documents.notice_info"]).toContain("nichts anzunehmen");
});

test("every enumeration of the protocol has its labels", () => {
  const groups: Record<string, readonly string[]> = {
    instrument: [
      "consent",
      "contract",
      "legitimate_interest",
      "legal_obligation",
      "processor_agreement",
      "confidentiality_terms",
      "source_terms",
    ],
    "user.basis": [
      "consent",
      "contract",
      "legitimate_interest",
      "legal_obligation",
      "processor_agreement",
      "confidentiality_terms",
      "source_terms",
    ],
    tier: ["editorial", "additive", "breaking"],
    "policy.state": ["pending", "approved", "published", "rejected"],
    document: ["privacy_notice", "terms", "processing_agreement", "data_use"],
    event: [
      "notice_shown",
      "accepted",
      "granted",
      "withdrawn",
      "objected",
      "request_export",
      "request_erasure",
      "request_completed",
    ],
    "request.kind": ["export", "erasure"],
    "request.status": ["pending", "in_progress", "completed", "failed"],
    "user.request.status": ["pending", "in_progress", "completed", "failed"],
    operation: ["collect", "store", "use", "share"],
    class: ["personal", "confidential", "public"],
    owner: ["person", "organisation", "public"],
    "log.fault": ["gap", "broken_link", "event_id_mismatch", "entry_hash_mismatch"],
  };
  for (const [group, values] of Object.entries(groups)) {
    for (const value of values)
      expect(isMessageKey(`${group}.${value}`), `${group}.${value}`).toBe(true);
  }
});

test("the locale is the first requested one the dashboards are written in", () => {
  expect(pickLocale(["de-AT", "en"])).toBe("de");
  expect(pickLocale(["fr", "en-GB"])).toBe("en");
  expect(pickLocale(["fr", "it"])).toBe("en");
  expect(pickLocale([null, undefined, "DE"])).toBe("de");
  expect(pickLocale([])).toBe("en");
});

test("placeholders are filled, unknown ones left alone", () => {
  expect(fill("{count} of {total}", { count: 2, total: 5 })).toBe("2 of 5");
  expect(fill("Hello {name}", {})).toBe("Hello {name}");
  expect(translate("de", "records.page", { page: 3 })).toBe("Seite 3");
  expect(translate("en", "records.page", { page: 3 })).toBe("Page 3");
});

test("an enumeration value the catalogue does not know is shown as it is", () => {
  expect(label("de", "tier", "breaking")).toBe("Wesentlich");
  expect(label("en", "tier", "from_a_newer_core")).toBe("from_a_newer_core");
  expect(label("en", "constructor", "name")).toBe("name");
});

test("dates, hashes and form values", () => {
  expect(formatDate("en-GB", "2026-11-29T12:00:00.000Z")).toBe("29 Nov 2026");
  expect(formatDate("de", "2026-11-29T12:00:00.000Z")).toBe("29.11.2026");
  expect(shortHash(`sha256:${"ab".repeat(32)}`)).toBe("ababababab");
  expect(shortHash("plain")).toBe("plain");
  expect(localInputToTimestamp("")).toBeUndefined();
  expect(localInputToTimestamp("not a date")).toBeUndefined();
  expect(localInputToTimestamp("2026-12-01T09:30")).toBe(
    new Date("2026-12-01T09:30").toISOString(),
  );
});
