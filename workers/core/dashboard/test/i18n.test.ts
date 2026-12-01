import {
  ACTIVATIONS,
  BASE_CATEGORIES,
  CATEGORY_LABELS,
  CHANGE_CODES,
  CHANGE_ERROR_CODES,
  CHANGE_NOTE_CODES,
  CONSENT_PROOF_FAILURES,
  CSP_MODES,
  DATA_OWNERS,
  DELETION_CAUSES,
  DELETION_METHODS,
  DELETION_TASK_STATUSES,
  DRIFT_KINDS,
  EVENT_TYPES,
  FINDING_KINDS,
  FINDING_SOURCES,
  FindingSchema,
  GRANT_STATES,
  HOLDING_TARGET_KINDS,
  INPUT_KINDS,
  KEY_CLASSES,
  OPERATIONS,
  ORIGINS,
  POLICY_SOURCES,
  POLICY_VERSION_STATES,
  PROOF_BUTTONS,
  PROOF_FAILURES,
  PROOF_SURFACES,
  REQUEST_KINDS,
  REQUEST_STATUSES,
  TIERS,
  TRACE_KINDS,
  WAITING_SOURCES,
} from "@consentedge/schema";
import { expect, test } from "vitest";
import { FINDING_ATTRIBUTE } from "../src/admin/findings.ts";
import { LIST_FIELDS } from "../src/admin/policy-editor.ts";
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

test("consent is allowed and withdrawn, and a policy is never agreed to", () => {
  // What people see in the portal: the policy is read and its optional parts are chosen.
  for (const catalogue of [en, de]) {
    for (const key of keys.filter((name) => name.startsWith("user."))) {
      expect(catalogue[key], key).not.toMatch(/\b(agree|i accept|zustimm|einverstanden)/i);
    }
  }
  expect(en["user.choices.equal"]).toContain("one press withdraws");
  expect(de["user.choices.equal"]).toContain("ein Druck widerruft");
});

test("every enumeration of the protocol has its labels", () => {
  const groups: Record<string, readonly string[]> = {
    tier: TIERS,
    "policy.state": POLICY_VERSION_STATES,
    "policy.source": POLICY_SOURCES,
    "policy.error": CHANGE_ERROR_CODES,
    "policy.note": CHANGE_NOTE_CODES,
    reason: CHANGE_CODES,
    category: BASE_CATEGORIES,
    csp: CSP_MODES,
    review: ["reviewed", "pending"],
    event: EVENT_TYPES,
    origin: ORIGINS,
    "finding.kind": FINDING_KINDS,
    "finding.decision": FindingSchema.entries.decision.options,
    "finding.source": FINDING_SOURCES,
    "findings.attribute": Object.values(FINDING_ATTRIBUTE),
    "findings.add.hint": FINDING_KINDS,
    "drift.kind": DRIFT_KINDS,
    "request.kind": REQUEST_KINDS,
    "request.status": REQUEST_STATUSES,
    "user.request.status": REQUEST_STATUSES,
    "task.status": DELETION_TASK_STATUSES,
    "task.cause": DELETION_CAUSES,
    "deletion.kind": HOLDING_TARGET_KINDS,
    "deletion.how": DELETION_METHODS,
    "waiting.source": ["core", ...WAITING_SOURCES],
    operation: OPERATIONS,
    owner: DATA_OWNERS,
    "proof.failure": [...PROOF_FAILURES, ...CONSENT_PROOF_FAILURES],
    "proof.surface": PROOF_SURFACES,
    "proof.button": PROOF_BUTTONS,
    "proof.activation": ACTIVATIONS,
    "proof.input": INPUT_KINDS,
    "proof.sample": TRACE_KINDS,
    "proof.key": KEY_CLASSES,
    "proof.signer": ["gate", "core"],
    "user.choice.state": GRANT_STATES,
    "user.blocked": ["session", "party"],
    "editor.field": LIST_FIELDS,
    "log.fault": ["gap", "broken_link", "event_id_mismatch", "entry_hash_mismatch"],
  };
  for (const [group, values] of Object.entries(groups)) {
    for (const value of values)
      expect(isMessageKey(`${group}.${value}`), `${group}.${value}`).toBe(true);
  }
  for (const tier of TIERS) expect(isMessageKey(`tier.${tier}.meaning`)).toBe(true);
  for (const mode of CSP_MODES) expect(isMessageKey(`csp.${mode}.meaning`)).toBe(true);
  for (const field of LIST_FIELDS) expect(isMessageKey(`editor.field.${field}_hint`)).toBe(true);
});

test("the base categories are named as the schema package names them", () => {
  for (const category of BASE_CATEGORIES) {
    expect(label("en", "category", category)).toBe(CATEGORY_LABELS.en[category]);
    expect(label("de", "category", category)).toBe(CATEGORY_LABELS.de[category]);
  }
  expect(label("en", "category", "performance")).toBe("performance");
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
