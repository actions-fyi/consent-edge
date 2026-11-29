/**
 * Helpers for the tests of manifests and policy versions: building submissions, submitting them as
 * CI, approving as the privacy contact and publishing.
 */
import { hashSection, ROUTES, buildPath } from "@consentedge/schema";
import type {
  Hash,
  Instrument,
  ManifestInput,
  ManifestSubmitResponse,
  Tier,
} from "@consentedge/schema";
import { env } from "cloudflare:workers";
import { runScheduled, type ScheduledReport } from "../../src/scheduled.ts";
import {
  call,
  callAdmin,
  ciToken,
  CI_TRUST,
  PRIVACY_CONTACT,
  registerApp,
  type TestApp,
} from "./harness.ts";

/** One declaration of a test manifest, with the text of its section. */
export interface Declared {
  name: string;
  instrument: Instrument;
  text?: string;
  revision?: number;
  optional?: boolean;
  class?: "personal" | "confidential" | "public";
  owner?: "person" | "organisation" | "public";
  recipients?: string[];
  locale?: string;
}

/** The body of a manifest submission and what it was built from. */
export interface Submission {
  manifest: ManifestInput;
  sections: { hash: Hash; text: string }[];
  tier: Tier;
  effectiveAt?: string;
}

/** Builds a submission for `app` from declarations. */
export async function submission(
  app: string,
  declared: readonly Declared[],
  tier: Tier,
  options: { effectiveAt?: string; commit?: string } = {},
): Promise<Submission> {
  const sections = new Map<Hash, string>();
  const purposes: ManifestInput["purposes"] = [];
  for (const purpose of declared) {
    const text = purpose.text;
    const hash = text === undefined ? undefined : await hashSection(text);
    if (hash !== undefined && text !== undefined) sections.set(hash, text);
    purposes.push({
      id: `${app}/${purpose.name}`,
      class: purpose.class ?? "personal",
      owner: purpose.owner ?? "person",
      instrument: purpose.instrument,
      optional: purpose.optional ?? purpose.instrument === "consent",
      revision: purpose.revision ?? 1,
      data: { "contact.email": ["use"] },
      recipients: purpose.recipients ?? [],
      ...(hash === undefined
        ? {}
        : {
            section: {
              path: `sections/${purpose.name}.md`,
              hash,
              ...(purpose.locale === undefined ? {} : { locale: purpose.locale }),
            },
          }),
    });
  }
  return {
    manifest: {
      v: 0,
      app,
      commit: options.commit ?? "4f1c2ab",
      purposes,
      stores: [],
      lowering: [],
    },
    sections: [...sections].map(([hash, text]) => ({ hash, text })),
    tier,
    ...(options.effectiveAt === undefined ? {} : { effectiveAt: options.effectiveAt }),
  };
}

/** Submits a body to `POST /v1/apps/{app}/manifests` as CI. */
export async function submit(
  app: string,
  body: unknown,
  token?: string,
): Promise<{ status: number; body: ManifestSubmitResponse & Record<string, unknown> }> {
  const response = await call(buildPath(ROUTES.manifestSubmit, { app }), {
    body,
    token: token ?? (await ciToken()),
  });
  return { status: response.status, body: await response.json() };
}

/** Names the privacy contact and the deployment's variables, as the first step of setup. */
export async function setUp(variables: Record<string, string> = {}): Promise<void> {
  const { status } = await callAdmin("/setup", {
    method: "PUT",
    body: { privacyContact: PRIVACY_CONTACT, variables },
  });
  if (status !== 200) throw new Error(`Setup failed: ${status}`);
}

/** Registers a test app that trusts the tests' CI and listens at `https://<app>.test`. */
export async function registerFullApp(app: TestApp): Promise<void> {
  await registerApp(app, undefined, { baseUrl: `https://${app}.test`, ciTrust: [CI_TRUST] });
}

/** Approves policy versions as the privacy contact. */
export async function approve(ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    const { status } = await callAdmin(`/policy-versions/${encodeURIComponent(id)}/approve`, {
      method: "POST",
    });
    if (status !== 200) throw new Error(`Approval failed: ${status}`);
  }
}

/** Runs the scheduled jobs as if it were `at` (default: a second from now). */
export function schedule(at: number = Date.now() + 1000): Promise<ScheduledReport> {
  return runScheduled(env, at);
}

/** Submits, approves and publishes a change in one go. Returns the submission's response. */
export async function release(app: string, body: Submission): Promise<ManifestSubmitResponse> {
  const submitted = await submit(app, body);
  if (submitted.status !== 201) {
    throw new Error(`Submission failed: ${submitted.status} ${JSON.stringify(submitted.body)}`);
  }
  await approve(submitted.body.policyVersions.map((version) => version.id));
  await schedule();
  return submitted.body;
}
