/**
 * Words for the changes a check detects (protocol §4).
 */
import type { TierReason } from "@consentedge/schema";
import type { BaseInfo } from "../check/evaluate.ts";

const REASONS: Readonly<Record<TierReason["code"], string>> = {
  section_text_changed: "section text changed",
  declaration_narrowed: "declaration narrowed",
  declaration_detail_changed: "routes, section path or section variant changed",
  purpose_removed: "purpose removed",
  feature_removed: "feature removed",
  recipient_added: "new recipient",
  data_item_added: "new data item",
  operation_added: "new operation",
  cookie_added: "new cookie",
  stored_item_added: "new stored item",
  purpose_added: "new purpose",
  feature_added: "new feature",
  feature_extended: "feature needs a further purpose",
  instrument_changed: "instrument changed",
  optional_made_required: "optional purpose made required",
  retention_lengthened: "retention lengthened",
  revision_raised: "revision raised",
  class_changed: "data class changed",
  owner_changed: "data owner changed",
  purpose_readded: "purpose declared again after it was removed",
};

/** One detected change in words, e.g. `new recipient: mailer`. */
export function describeReason(reason: TierReason): string {
  const text = REASONS[reason.code];
  return reason.subject === undefined ? text : `${text}: ${reason.subject}`;
}

/** What a reason is about: the purpose, or `feature <id>`. */
export function reasonTarget(reason: TierReason): string {
  return reason.purpose ?? (reason.feature === undefined ? "" : `feature ${reason.feature}`);
}

/** The base of the comparison in words. */
export function describeBase(base: BaseInfo): string {
  switch (base.source) {
    case "none":
      return base.from === undefined
        ? "none (first publication)"
        : `none (nothing published at ${base.from})`;
    case "core":
      return `${base.hash} (published, from ${base.from})`;
    case "file":
      return `${base.hash} (from ${base.from})`;
    case "git":
      return `${base.hash} (compiled from git ref ${base.from})`;
  }
}
