/**
 * What the middleware reports after responses (protocol §11, §12): findings, drift and
 * Content-Security-Policy violations. Each is stored once and counted up when it is seen again.
 * None of them names a party.
 */
import {
  cspFinding,
  findingKey,
  hashCanonical,
  hostDecision,
  scriptDecision,
} from "@consentedge/schema";
import type {
  CspViolation,
  DeclarationSnapshot,
  DriftReport,
  Finding,
  Timestamp,
} from "@consentedge/schema";
import type { PolicyStore, ReportStore, Seen } from "../store/index.ts";

/**
 * The most distinct rows core keeps per app: of findings of one source, of drift reports, and of
 * Content-Security-Policy violations. What browsers report reaches core without a party and
 * without proof, so anybody can invent hosts and pages. Beyond the cap a report still counts up
 * what is known, and adds nothing new; an administrator dismisses rows to make room.
 */
export const MAX_REPORT_ROWS = 2000;

/** Rows that were not seen for this many days are removed by the scheduled run. */
export const REPORT_RETENTION_DAYS = 90;

/** Merges entries with the same key: counts add up, the earliest and the latest time are kept. */
function merge<T extends { key: string; count: number; seenAt: Timestamp }>(rows: T[]): Seen<T>[] {
  const byKey = new Map<string, Seen<T>>();
  for (const row of rows) {
    const known = byKey.get(row.key);
    if (!known) {
      byKey.set(row.key, { ...row, firstSeenAt: row.seenAt });
    } else {
      known.count += row.count;
      if (row.seenAt > known.seenAt) known.seenAt = row.seenAt;
      if (row.seenAt < known.firstSeenAt) known.firstSeenAt = row.seenAt;
    }
  }
  return [...byKey.values()];
}

async function keyOf(app: string, identity: unknown): Promise<string> {
  return hashCanonical({ app, identity });
}

async function seenFindings(
  app: string,
  findings: readonly Finding[],
): Promise<Seen<Omit<Finding, "count" | "seenAt">>[]> {
  return merge(
    await Promise.all(
      findings.map(async (finding) => ({
        ...finding,
        key: await keyOf(app, findingKey(finding)),
      })),
    ),
  );
}

/** Stores findings (protocol §12, "Findings"). Returns how many entries were taken. */
export async function recordFindings(
  store: ReportStore,
  app: string,
  findings: readonly Finding[],
): Promise<number> {
  await store.recordFindings(app, await seenFindings(app, findings), MAX_REPORT_ROWS);
  return findings.length;
}

/** Stores drift reports (protocol §12, "Verification after"). Returns how many were taken. */
export async function recordDrift(
  store: ReportStore,
  app: string,
  reports: readonly DriftReport[],
): Promise<number> {
  const rows = await Promise.all(
    reports.map(async (report) => {
      const { count, seenAt, ...identity } = report;
      return { ...identity, count, seenAt, key: await keyOf(app, identity) };
    }),
  );
  await store.recordDrift(app, merge(rows), MAX_REPORT_ROWS);
  return reports.length;
}

/**
 * What covers a violation among the declarations of the version in force: the declaration and
 * the pattern, or nothing. Nobody is entitled here: the question is only whether the policy
 * declares the host at all.
 */
function coverage(
  violation: CspViolation,
  declarations: readonly DeclarationSnapshot[],
): { declaration: string; pattern: string } | undefined {
  if (violation.host === undefined) return undefined;
  const byHost = hostDecision(violation.host, declarations, []);
  // A script with a known path is first looked up by the script patterns, which also see the
  // path; the host patterns and the hosts of the script patterns cover the rest.
  const byScript =
    violation.directive.startsWith("script-src") && violation.path !== undefined
      ? scriptDecision(
          { src: `https://${violation.host}${violation.path}` },
          "https://page.invalid/",
          declarations,
          [],
        )
      : undefined;
  const decision = byScript?.declaration === undefined ? byHost : byScript;
  return decision.declaration !== undefined && decision.pattern !== undefined
    ? { declaration: decision.declaration, pattern: decision.pattern }
    : undefined;
}

/**
 * Stores Content-Security-Policy violations and the findings they give (protocol §12, "Report
 * intake"). A violation with a host becomes a finding of source `csp`: `blocked` when a
 * declaration of the version in force covers the host, `unknown` otherwise. This is the live
 * detection of undeclared hosts.
 */
export async function recordCspReports(
  store: ReportStore & PolicyStore,
  app: string,
  violations: readonly CspViolation[],
  receivedAt: Timestamp,
): Promise<number> {
  const rows = await Promise.all(
    violations.map(async (violation) => ({
      ...violation,
      count: 1,
      seenAt: receivedAt,
      key: await keyOf(app, violation),
    })),
  );
  await store.recordCspViolations(app, merge(rows), MAX_REPORT_ROWS);
  const declarations = (await store.policyInForce(app))?.version.declarations ?? [];
  const findings = violations.flatMap((violation) => {
    const finding = cspFinding(violation, receivedAt, coverage(violation, declarations));
    return finding ? [finding] : [];
  });
  await store.recordFindings(app, await seenFindings(app, findings), MAX_REPORT_ROWS);
  return violations.length;
}
