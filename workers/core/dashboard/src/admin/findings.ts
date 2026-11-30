/**
 * Findings and drift for display and for dealing with them (protocol §12): which attribute of a
 * declaration covers a finding, the pattern to suggest, and whether the site's policy is written
 * here or served by the app.
 */
import type { FindingKind, PolicySource } from "@consentedge/schema";
import type { FindingRecord, PolicyVersionSummary } from "./api.ts";
import type { PatternAttribute } from "./policy-editor.ts";

/** The attribute of a declaration that covers a finding of each kind. */
export const FINDING_ATTRIBUTE: Readonly<Record<FindingKind, PatternAttribute>> = {
  cookie: "cookies",
  storage: "storage",
  script: "scripts",
  host: "hosts",
};

/**
 * The pattern that would cover a finding exactly: the cookie name or storage key, the host, or
 * for a script its host and path (`cdn.example/tag.js`), the path alone for a script of the
 * site's own origin. The administrator may widen it before adding it.
 */
export function suggestedPattern(finding: Pick<FindingRecord, "kind" | "name" | "host">): string {
  if (finding.kind === "host") return finding.host ?? "";
  if (finding.kind === "script") {
    const path = finding.name ?? "";
    return finding.host === undefined ? path : `${finding.host}${path}`;
  }
  return finding.name ?? "";
}

/** What a finding is called in a list: its name, its host, or both for a script. */
export function findingName(finding: Pick<FindingRecord, "kind" | "name" | "host">): string {
  if (finding.kind === "script") return suggestedPattern(finding);
  return finding.name ?? finding.host ?? "";
}

/**
 * Who writes a site's policy. `served`: the app owns it and serves a `PRIVACY.md`; it changes in
 * the app's repository. `authored`: it is written in this dashboard. `none`: no version yet.
 */
export type SiteKind = PolicySource | "none";

/** Who writes the policy of a site, by its newest version (versions come newest first). */
export function siteKind(versions: readonly Pick<PolicyVersionSummary, "version">[]): SiteKind {
  return versions[0]?.version.source ?? "none";
}

/**
 * The version a change in the dashboard starts from: the newest one that is not rejected or
 * superseded, so that a change builds on what already waits for approval. Null when there is
 * none.
 */
export function editBase<T extends Pick<PolicyVersionSummary, "version">>(
  versions: readonly T[],
): T | null {
  return (
    versions.find((entry) => ["pending", "approved", "in_force"].includes(entry.version.state)) ??
    null
  );
}
