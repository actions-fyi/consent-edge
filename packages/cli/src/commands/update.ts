/**
 * `consentedge update`: brings the repository's generated state in line. It raises the revisions
 * `detectDrift` lists, then writes the lock file, the route map and the build module. With
 * `--check` it writes nothing and fails when anything would change.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { formatDiagnostic } from "../diagnostics.ts";
import { EXIT, type ExitCode } from "../exit-codes.ts";
import { inspect, PRIVACY_FILE_NAME, type Inspection } from "../inspect.ts";
import type { CliIo } from "../io.ts";
import { checkReport, invalidPolicyReport, raises } from "../report/report.ts";
import { driftLine } from "../report/text.ts";
import { raiseRevisions } from "../revision.ts";
import { resolveRoot } from "./project.ts";

/** Options of `consentedge update`. */
export interface UpdateOptions {
  root?: string | undefined;
  tsconfig?: string | undefined;
  module?: string | undefined;
  /** Write nothing; fail when a revision is to be raised or a generated file is stale. */
  check?: boolean | undefined;
}

/** The `update` command. */
export async function updateCommand(io: CliIo, options: UpdateOptions): Promise<ExitCode> {
  const where = {
    root: resolveRoot(io, options.root),
    tsconfig: options.tsconfig,
    module: options.module,
  };
  const first = await inspect(where);
  const report = first.ok ? await checkReport(first) : invalidPolicyReport(first);
  if (!first.ok || report.status === "invalid") {
    for (const diagnostic of report.invalid) io.stderr(`${formatDiagnostic(diagnostic)}\n`);
    io.stderr("consentedge: nothing written: repair the errors above first\n");
    return EXIT.invalid;
  }
  if (report.drift.length > 0) {
    io.stderr("Drift: the data paths changed and the declarations did not.\n");
    for (const entry of report.drift) io.stderr(`  ${driftLine(entry)}\n`);
    io.stderr(
      "consentedge: nothing written: change the declarations in PRIVACY.md so that they cover the change, or take it back\n",
    );
    return EXIT.failed;
  }

  if (options.check) {
    for (const entry of report.raise) {
      io.stdout(
        `stale    ${PRIVACY_FILE_NAME} (revision of ${entry.declaration}: ${entry.from} -> ${entry.to})\n`,
      );
    }
    for (const file of report.stale) io.stdout(`stale    ${file}\n`);
    if (report.raise.length === 0 && report.stale.length === 0) {
      io.stdout("Everything is up to date.\n");
      return EXIT.ok;
    }
    io.stderr('consentedge: run "consentedge update" and commit the result\n');
    return EXIT.failed;
  }

  let current: Inspection = first;
  const raised = raises(first);
  if (raised.length > 0) {
    const privacy = raiseRevisions(
      first.privacy,
      raised.map((entry) => ({ line: first.lines[entry.declaration] ?? 0, revision: entry.to })),
    );
    const again = await inspect(where, { privacy, analysis: first.analysis });
    if (!again.ok || again.raise.length > 0 || again.drift.drift.length > 0) {
      throw new Error("Raising the revisions did not bring the declarations in line");
    }
    await writeFile(path.join(where.root, PRIVACY_FILE_NAME), privacy);
    for (const entry of raised) {
      io.stdout(`raised   ${entry.declaration}: revision ${entry.from} -> ${entry.to}\n`);
    }
    current = again;
  }

  for (const file of current.files) {
    const stale = raised.length > 0 || current.stale.includes(file.path);
    if (!stale) {
      io.stdout(`current  ${file.path}\n`);
      continue;
    }
    const target = path.join(where.root, file.path);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.content);
    io.stdout(`written  ${file.path}\n`);
  }
  return EXIT.ok;
}
