/**
 * `consentedge push`: submits the manifest with its section texts to core (protocol §10), as CI
 * does after a merge.
 */
import {
  isTimestamp,
  type Hash,
  type ManifestSubmitRequest,
  type ManifestSubmitResponse,
} from "@consentedge/schema";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit-codes.ts";
import type { CliIo } from "../io.ts";
import { submitManifest } from "../remote/core.ts";
import { oidcAudience, resolveToken } from "../remote/oidc.ts";
import {
  compileProject,
  parseTier,
  printDiagnostics,
  printInvalid,
  resolveCommit,
  resolveRoot,
} from "./project.ts";

/** Options of `consentedge push`. */
export interface PushOptions {
  root?: string | undefined;
  /** The declared tier; overrides `tier` in `consentedge.yaml`. */
  tier?: string | undefined;
  commit?: string | undefined;
  /** A ready bearer token, for local testing. */
  token?: string | undefined;
  /** The audience of the OIDC token. Default: core's URL. */
  audience?: string | undefined;
  /** When the policy versions take effect (RFC 3339, UTC, milliseconds). */
  effectiveAt?: string | undefined;
  /** Print the request body and send nothing. */
  dryRun?: boolean | undefined;
  /** Print core's answer as JSON. */
  json?: boolean | undefined;
}

function renderResponse(response: ManifestSubmitResponse): string {
  const lines = [
    `Submitted manifest ${response.manifest}.`,
    `Tier: declared ${response.tier.declared}, minimum ${response.tier.minimum}.`,
  ];
  if (response.policyVersions.length === 0) {
    lines.push("No policy versions were created.");
  } else {
    lines.push(`Policy versions created (${response.policyVersions.length}):`);
    for (const record of response.policyVersions) {
      const { document, locale, region, effectiveAt } = record.version;
      lines.push(
        `  ${record.state}  ${document} ${locale} ${region}  effective ${effectiveAt}  ${record.id}`,
      );
    }
    lines.push("The privacy contact approves them in the admin dashboard.");
  }
  if (response.review.loweringProcessors.length > 0) {
    lines.push(`Flagged for review: lowering ${response.review.loweringProcessors.join(", ")}.`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * The `push` command. The token is `--token`, else `CONSENTEDGE_TOKEN`, else a GitHub Actions
 * OIDC token requested with core's URL as audience. The token is never printed.
 */
export async function pushCommand(io: CliIo, options: PushOptions): Promise<ExitCode> {
  const root = resolveRoot(io, options.root);
  const flagTier = parseTier(options.tier);
  if (options.effectiveAt !== undefined && !isTimestamp(options.effectiveAt)) {
    throw new UsageError(
      `--effective-at expects a UTC time with milliseconds, e.g. 2026-12-15T00:00:00.000Z, got ${options.effectiveAt}`,
    );
  }
  const commit = await resolveCommit(io, root, options.commit);
  if (commit === undefined) {
    throw new UsageError("Cannot tell the commit: not a git repository. Pass --commit");
  }
  const compiled = await compileProject(root, commit);
  if (!compiled.ok) {
    printDiagnostics(io, [...compiled.errors, ...compiled.warnings]);
    printInvalid(io, compiled.errors);
    return EXIT.invalid;
  }
  printDiagnostics(io, compiled.warnings);

  const tier = flagTier ?? compiled.config.tier;
  if (tier === undefined) {
    throw new UsageError(
      'No tier is declared: set "tier" in privacy/consentedge.yaml or pass --tier',
    );
  }
  const request: ManifestSubmitRequest = {
    manifest: compiled.manifest,
    sections: Object.entries(compiled.sections).map(([hash, text]) => ({
      hash: hash as Hash,
      text,
    })),
    tier,
    ...(options.effectiveAt === undefined ? {} : { effectiveAt: options.effectiveAt }),
  };
  if (options.dryRun) {
    io.stdout(`${JSON.stringify(request, null, 2)}\n`);
    return EXIT.ok;
  }

  const { core, app } = compiled.config;
  const token = await resolveToken({
    flag: options.token,
    env: io.env,
    audience: options.audience ?? oidcAudience(core),
    fetch: io.fetch,
  });
  const response = await submitManifest(
    { core, app, fetch: io.fetch, ...(token === undefined ? {} : { token }) },
    request,
  );
  io.stdout(options.json ? `${JSON.stringify(response, null, 2)}\n` : renderResponse(response));
  return EXIT.ok;
}
