import path from "node:path";
import {
  ManifestSubmitRequestSchema,
  PROBLEM_CONTENT_TYPE,
  PROTOCOL_HEADER,
  hashManifest,
  hashSection,
  policyVersionId,
  problem,
  type ManifestSubmitRequest,
  type ManifestSubmitResponse,
} from "@consentedge/schema";
import * as v from "valibot";
import { expect, test } from "vitest";
import { EXIT } from "../src/index.ts";
import { cli, edit, git, httpServer, json, sampleApp, type Received } from "./helpers.ts";
import type { ServerResponse } from "node:http";

const COMMIT = "4f1c2ab9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5";

/**
 * A stand-in for core's submit endpoint: it validates the body with the protocol's schema, as
 * core does, and answers with one pending policy version.
 */
async function submitEndpoint(request: Received, response: ServerResponse): Promise<void> {
  if (request.method !== "POST" || request.url !== "/v1/apps/example/manifests") {
    return json(response, 404, problem("not_found"), PROBLEM_CONTENT_TYPE);
  }
  if (!/^Bearer \S+$/.test(request.headers.authorization ?? "")) {
    return json(response, 401, problem("unauthorized"), PROBLEM_CONTENT_TYPE);
  }
  const parsed = v.safeParse(ManifestSubmitRequestSchema, JSON.parse(request.body));
  if (!parsed.success) {
    return json(
      response,
      400,
      problem("invalid_request", { detail: parsed.issues[0].message }),
      PROBLEM_CONTENT_TYPE,
    );
  }
  const { manifest, sections, tier } = parsed.output;
  const version = {
    v: 0 as const,
    document: "privacy_notice",
    locale: "en",
    region: "EU",
    sections: sections.map((section) => section.hash),
    manifest: await hashManifest(manifest),
    effectiveAt: parsed.output.effectiveAt ?? "2026-12-15T00:00:00.000Z",
  };
  const body: ManifestSubmitResponse = {
    manifest: version.manifest,
    tier: { declared: tier, minimum: "additive" },
    policyVersions: [
      { id: await policyVersionId(version), version, state: "pending", revision: 1 },
    ],
    review: { loweringProcessors: manifest.lowering.map((entry) => entry.processor) },
  };
  return json(response, 201, body);
}

async function projectFor(core: string): Promise<string> {
  const root = await sampleApp();
  await edit(root, "privacy/consentedge.yaml", (text) =>
    text.replace("core: https://consent.example.com", `core: ${core}`),
  );
  return root;
}

test("push submits the manifest and its sections in the protocol's request body", async () => {
  const core = await httpServer(submitEndpoint);
  const root = await projectFor(core.url);
  const result = await cli(["push", "--commit", COMMIT, "--token", "local.test.token"], {
    cwd: root,
  });
  expect(result.stderr.replace(/^.*warning:.*\n/gm, "")).toBe("");
  expect(result.code).toBe(EXIT.ok);

  expect(core.requests).toHaveLength(1);
  const request = core.requests[0] as Received;
  expect(request.headers.authorization).toBe("Bearer local.test.token");
  expect(request.headers["content-type"]).toBe("application/json");
  expect(request.headers[PROTOCOL_HEADER.toLowerCase()]).toBe("0");

  const body = v.parse(ManifestSubmitRequestSchema, JSON.parse(request.body));
  expect(body.tier).toBe("additive");
  expect(body).not.toHaveProperty("effectiveAt");
  expect(body.manifest).toMatchObject({ app: "example", commit: COMMIT });
  // Every section the manifest references is sent, and each text hashes to its hash.
  const referenced = body.manifest.purposes.map((purpose) => purpose.section?.hash);
  expect(body.sections.map((section) => section.hash).toSorted()).toEqual(referenced.toSorted());
  for (const section of body.sections) expect(await hashSection(section.text)).toBe(section.hash);
  expect(body.sections.map((section) => section.text).join("\n")).toContain("Example GmbH");
  expect(request.body).not.toContain("{{");

  // The pending policy versions core created are printed.
  expect(result.stdout).toContain(`Submitted manifest ${await hashManifest(body.manifest)}.`);
  expect(result.stdout).toContain("Tier: declared additive, minimum additive.");
  expect(result.stdout).toContain("Policy versions created (1):");
  expect(result.stdout).toMatch(
    / {2}pending {2}privacy_notice en EU {2}effective 2026-12-15T00:00:00\.000Z {2}sha256:[0-9a-f]{64}\n/,
  );
  expect(result.stdout).toContain("Flagged for review: lowering stats.count-users.");
  expect(result.stdout).not.toContain("local.test.token");
});

test("--tier and --effective-at reach the body; --json prints core's answer", async () => {
  const core = await httpServer(submitEndpoint);
  const root = await projectFor(core.url);
  const result = await cli(
    [
      "push",
      "--commit",
      COMMIT,
      "--tier",
      "breaking",
      "--effective-at",
      "2027-01-01T00:00:00.000Z",
      "--json",
    ],
    { cwd: root, env: { CONSENTEDGE_TOKEN: "env.test.token" } },
  );
  expect(result.code).toBe(EXIT.ok);
  const body = JSON.parse((core.requests[0] as Received).body) as ManifestSubmitRequest;
  expect(body).toMatchObject({ tier: "breaking", effectiveAt: "2027-01-01T00:00:00.000Z" });
  expect(core.requests[0]?.headers.authorization).toBe("Bearer env.test.token");
  const answer = JSON.parse(result.stdout) as ManifestSubmitResponse;
  expect(answer.policyVersions[0]).toMatchObject({
    state: "pending",
    version: { effectiveAt: "2027-01-01T00:00:00.000Z" },
  });
});

test("in GitHub Actions the token is an OIDC token requested with core's URL as audience", async () => {
  const core = await httpServer(submitEndpoint);
  const github = await httpServer((request, response) => {
    if (request.headers.authorization !== "Bearer runner-request-token") {
      return json(response, 401, {});
    }
    return json(response, 200, { value: "oidc.token.from-github" });
  });
  const root = await projectFor(`${core.url}/`);
  const env = {
    ACTIONS_ID_TOKEN_REQUEST_URL: `${github.url}/token?api-version=2.0`,
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runner-request-token",
    GITHUB_SHA: COMMIT,
  };
  const result = await cli(["push"], { cwd: root, env });
  expect(result.code).toBe(EXIT.ok);

  expect(github.requests).toHaveLength(1);
  const asked = new URL((github.requests[0] as Received).url, github.url);
  expect(asked.pathname).toBe("/token");
  expect(asked.searchParams.get("api-version")).toBe("2.0");
  expect(asked.searchParams.get("audience")).toBe(core.url);
  expect(core.requests[0]?.headers.authorization).toBe("Bearer oidc.token.from-github");
  // The commit is the one the workflow runs for.
  expect(
    (JSON.parse((core.requests[0] as Received).body) as ManifestSubmitRequest).manifest.commit,
  ).toBe(COMMIT);

  await cli(["push", "--audience", "consentedge"], { cwd: root, env });
  expect(
    new URL((github.requests[1] as Received).url, github.url).searchParams.get("audience"),
  ).toBe("consentedge");
});

test("without --commit and GITHUB_SHA the commit is the one checked out", async () => {
  const core = await httpServer(submitEndpoint);
  const root = await projectFor(core.url);
  await git(root, "init", "--quiet");
  await git(root, "add", ".");
  await git(root, "commit", "--quiet", "-m", "declare");
  const head = await git(root, "rev-parse", "HEAD");
  expect((await cli(["push", "--token", "t"], { cwd: root })).code).toBe(EXIT.ok);
  expect(
    (JSON.parse((core.requests[0] as Received).body) as ManifestSubmitRequest).manifest.commit,
  ).toBe(head);
});

test("no token: exit code 4, nothing is sent", async () => {
  const core = await httpServer(submitEndpoint);
  const root = await projectFor(core.url);
  const result = await cli(["push", "--commit", COMMIT], { cwd: root });
  expect(result.code).toBe(EXIT.unavailable);
  expect(result.stderr).toContain('the job needs "permissions: id-token: write"');
  expect(core.requests).toHaveLength(0);

  const github = await httpServer((_request, response) => json(response, 403, {}));
  const refused = await cli(["push", "--commit", COMMIT], {
    cwd: root,
    env: { ACTIONS_ID_TOKEN_REQUEST_URL: github.url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "x" },
  });
  expect(refused.code).toBe(EXIT.unavailable);
  expect(refused.stderr).toContain("GitHub did not issue an OIDC token: HTTP 403");
  expect(core.requests).toHaveLength(0);
});

test("core refuses: exit code 4 with the problem's title and detail", async () => {
  const core = await httpServer((_request, response) =>
    json(
      response,
      403,
      problem("forbidden", { detail: "Repository example/app may not publish for this app" }),
      PROBLEM_CONTENT_TYPE,
    ),
  );
  const root = await projectFor(core.url);
  const result = await cli(["push", "--commit", COMMIT, "--token", "secret.test.token"], {
    cwd: root,
  });
  expect(result.code).toBe(EXIT.unavailable);
  expect(result.stderr).toContain("Core refused to accept the manifest (HTTP 403)");
  expect(result.stderr).toContain("Repository example/app may not publish for this app");
  expect(result.stderr + result.stdout).not.toContain("secret.test.token");
});

test("an answer that is not the protocol's is an error, not a success", async () => {
  const core = await httpServer((_request, response) => json(response, 200, { ok: true }));
  const root = await projectFor(core.url);
  const result = await cli(["push", "--commit", COMMIT, "--token", "t"], { cwd: root });
  expect(result.code).toBe(EXIT.unavailable);
  expect(result.stderr).toContain("does not follow protocol 0");
});

test("--dry-run prints the body and needs neither token nor core", async () => {
  const root = await projectFor("http://127.0.0.1:1");
  const result = await cli(["push", "--commit", COMMIT, "--dry-run"], { cwd: root });
  expect(result.code).toBe(EXIT.ok);
  const body = v.parse(ManifestSubmitRequestSchema, JSON.parse(result.stdout));
  expect(body.sections).toHaveLength(4);
});

test("wrong usage and invalid declarations", async () => {
  const core = await httpServer(submitEndpoint);
  const root = await projectFor(core.url);
  const usage = [
    ["push", "--effective-at", "2027-01-01"],
    ["push", "--tier", "big"],
    // Not a git repository and no commit given.
    ["push", "--token", "t"],
  ];
  for (const args of usage)
    expect((await cli(args, { cwd: root })).code, args.join(" ")).toBe(EXIT.usage);

  await edit(root, "privacy/consentedge.yaml", (text) => text.replace("tier: additive\n", ""));
  const undeclared = await cli(["push", "--commit", COMMIT, "--token", "t"], { cwd: root });
  expect(undeclared.code).toBe(EXIT.usage);
  expect(undeclared.stderr).toContain("No tier is declared");

  await edit(
    root,
    path.join("privacy", "sections", "newsletter.md"),
    (text) => `${text}{{unknown}}\n`,
  );
  const invalid = await cli(["push", "--commit", COMMIT, "--token", "t", "--tier", "additive"], {
    cwd: root,
  });
  expect(invalid.code).toBe(EXIT.invalid);
  expect(invalid.stderr).toContain(
    "privacy/sections/newsletter.md:6:1: error: Template variable {{unknown}}",
  );
  expect(core.requests).toHaveLength(0);
});
