/**
 * The whole system, end to end, on one machine: core and the example shop as real Workers in
 * workerd with real local bindings, the real `consentedge` CLI as a process in a working copy of
 * the shop's repository, and HTTP between all of them. Only what lies outside the system is
 * played: the two identity providers (admin sign-in, CI) and the people.
 *
 * The steps build on each other, as the life of a deployment does:
 *
 * 1. a first publication travels from the repository to a prompt at sign-in;
 * 2. an editorial, an additive and a breaking change do the same, each with its own effect;
 * 3. a company's administrator accepts a document for the company;
 * 4. core goes away and comes back;
 * 5. a withdrawal and an objection in the privacy centre reach the shop;
 * 6. records are exported, and export and erasure requests are brokered to the shop.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, onTestFailed, test } from "vitest";
import { admin, openPrivacyCentre, shop, signIn, type ShopPrompt } from "./support/clients.ts";
import { startEnvironment, type Environment } from "./support/environment.ts";
import {
  APP_ORIGIN,
  CORE_ORIGIN,
  MAIN_REF,
  OTHER_ADMIN,
  PULL_REQUEST_REF,
  REPOSITORY,
} from "./support/ports.ts";
import { until } from "./support/workers.ts";

const ALICE = "person:shop/alice";
const BOB = "person:shop/bob";
const ACME = "org:shop/acme";

interface VersionRow {
  id: string;
  state: string;
  tier: string;
  revision: number;
  rejectedBy: string | null;
  version: { document: string; effectiveAt: string };
}
interface Decision {
  purpose: string;
  entitled: boolean;
  reason: string;
}
interface MyData {
  stores: {
    "d1:accounts": { name: string; email: string } | null;
    "d1:newsletter": { topics: string[] } | null;
    "d1:page_views": { path: string }[];
  };
  decisions: Decision[];
  features: Record<string, boolean>;
}
interface StoredEvent {
  type: string;
  subject: string;
  origin: string;
  actor?: string;
  purpose?: string;
  document?: string;
  revision?: number;
  request?: string;
  deadline?: string;
}

let env: Environment;

/** The CI job of a pull request, and the job on `main` after the merge. */
const pullRequestJob = () => env.issuer.ciJob({ repository: REPOSITORY, ref: PULL_REQUEST_REF });
const mainJob = () => env.issuer.ciJob({ repository: REPOSITORY, ref: MAIN_REF });

async function versions(state: string): Promise<VersionRow[]> {
  const { body } = await admin<{ policyVersions: VersionRow[] }>(
    env.issuer,
    `/policy-versions?app=shop&state=${state}`,
  );
  return body.policyVersions;
}

async function enable(purpose: string): Promise<void> {
  const { status } = await admin(env.issuer, "/purposes", {
    method: "PUT",
    body: { purpose, enabled: true },
  });
  expect(status).toBe(200);
}

/**
 * Waits until the shop knows that the deployment has switched purposes on. Core pokes the shop
 * when a switch changes, and the shop's scheduled sync brings it as well; an isolate that read
 * the earlier state a moment ago may keep it for its cache time (30 seconds).
 */
async function switchedOn(purposes: readonly string[]): Promise<void> {
  await env.settle();
  await until(
    async () => {
      const { token } = await signIn("alice");
      const data = await myData(token);
      return purposes.every((purpose) => decision(data, purpose)?.reason !== "purpose_disabled");
    },
    "the shop to learn which purposes are switched on",
    45_000,
  );
}

/** The privacy contact approves everything that is pending. */
async function approvePending(): Promise<VersionRow[]> {
  const pending = await versions("pending");
  for (const row of pending) {
    const approved = await admin(
      env.issuer,
      `/policy-versions/${encodeURIComponent(row.id)}/approve`,
      {
        method: "POST",
      },
    );
    expect(approved.status).toBe(200);
  }
  return pending;
}

async function myData(token: string): Promise<MyData> {
  const { status, body } = await shop<MyData>("/my-data", { token });
  expect(status).toBe(200);
  return body;
}

function decision(data: MyData, purpose: string): Decision | undefined {
  return data.decisions.find((candidate) => candidate.purpose === purpose);
}

/** What the admin API exports about a subject. */
async function records(subject: string): Promise<StoredEvent[]> {
  const { status, body } = await admin<{ events: StoredEvent[] }>(
    env.issuer,
    `/export?subject=${encodeURIComponent(subject)}&app=shop`,
  );
  expect(status).toBe(200);
  return body.events;
}

/**
 * A change as it goes after the merge: CI pushes it, the privacy contact approves, core publishes
 * what is due, and the app is deployed with the build of the same declarations.
 */
async function release(commit: string): Promise<void> {
  const pushed = await env.project.cli(["push", "--commit", commit], { job: mainJob() });
  expect(pushed.stderr).toBe("");
  expect(pushed.code).toBe(0);
  await approvePending();
  await env.deployApp();
  await env.settle();
}

beforeAll(async () => {
  env = await startEnvironment();
});

afterAll(async () => {
  await env?.stop();
});

describe("v1", () => {
  // The logs of both Workers explain most failures.
  const explain = () =>
    onTestFailed(() => {
      // oxlint-disable-next-line no-console
      console.error(`core log:\n${env.core.logTail()}\n\napp log:\n${env.app.logTail()}`);
    });

  test("a first publication travels from the repository to a prompt at sign-in", async () => {
    explain();
    // Before anything is published the shop answers, and everything personal is off.
    const early = await signIn("alice");
    expect(early.prompts).toEqual([]);
    expect((await shop("/account", { token: early.token })).status).toBe(403);

    // The pull request's check. Core gives the published manifest to the app's CI only. The
    // CLI requests its token from the job's token endpoint, for core's URL as the audience.
    const anonymous = await env.project.cli(["check"]);
    expect(anonymous.code).toBe(4);
    expect(anonymous.stderr).toContain("Core refused to give the published manifest (HTTP 401)");
    const checked = await env.project.cli(["check", "--json"], { job: pullRequestJob() });
    expect(checked.stderr).toBe("");
    expect(checked.code).toBe(0);
    const report = JSON.parse(checked.stdout) as {
      ok: boolean;
      base: { source: string; from: string };
      tier: { declared: string; minimum: string };
    };
    // Core answered 404: nothing is published, so every purpose is new.
    expect(report).toMatchObject({
      ok: true,
      base: { source: "none", from: CORE_ORIGIN },
      tier: { declared: "additive", minimum: "additive" },
    });
    // The generated module in the repository is what the declarations compile to.
    expect((await env.project.cli(["build", "--check"])).code).toBe(0);

    // After the merge CI pushes. A pull request's token may read but not submit.
    const fromPullRequest = await env.project.cli(["push", "--commit", "1111111"], {
      job: pullRequestJob(),
    });
    expect(fromPullRequest.code).toBe(4);
    expect(fromPullRequest.stderr).toContain("HTTP 403");
    expect(await versions("pending")).toEqual([]);

    const effectiveAt = new Date(Date.now() + 8000).toISOString();
    const pushed = await env.project.cli(
      ["push", "--commit", "1111111", "--effective-at", effectiveAt, "--json"],
      { job: mainJob() },
    );
    expect(pushed.stderr).toBe("");
    expect(pushed.code).toBe(0);
    const submitted = JSON.parse(pushed.stdout) as {
      tier: { declared: string; minimum: string };
      policyVersions: { state: string; version: { document: string; effectiveAt: string } }[];
    };
    expect(submitted.tier).toEqual({ declared: "additive", minimum: "additive" });
    expect(
      submitted.policyVersions.map((row) => [row.version.document, row.state]).toSorted(),
    ).toEqual([
      ["data_use", "pending"],
      ["privacy_notice", "pending"],
      ["terms", "pending"],
    ]);
    expect(submitted.policyVersions.every((row) => row.version.effectiveAt === effectiveAt)).toBe(
      true,
    );

    // Pending: nothing is in force, and only the privacy contact can change that.
    const pending = await versions("pending");
    expect(pending).toHaveLength(3);
    const first = encodeURIComponent(pending[0]?.id ?? "");
    const notContact = await admin(env.issuer, `/policy-versions/${first}/approve`, {
      method: "POST",
      email: OTHER_ADMIN,
    });
    expect(notContact.status).toBe(403);
    expect(notContact.body).toMatchObject({ code: "not_privacy_contact" });
    await approvePending();
    expect((await versions("approved")).map((row) => row.tier)).toEqual([
      "additive",
      "additive",
      "additive",
    ]);

    // Approved, but not before the effective date.
    await env.core.runScheduled();
    expect(await versions("published")).toEqual([]);
    expect((await admin(env.issuer, "/apps/shop")).body).toMatchObject({ manifest: null });

    await sleep(Math.max(0, Date.parse(effectiveAt) - Date.now()) + 500);
    await env.core.runScheduled();
    const published = await versions("published");
    expect(published.map((row) => [row.version.document, row.revision]).toSorted()).toEqual([
      ["data_use", 1],
      ["privacy_notice", 1],
      ["terms", 1],
    ]);

    // New optional purposes start switched off for the deployment; the deployer offers them.
    const purposes = await admin<{ purposes: { purpose: string; enabled: boolean }[] }>(
      env.issuer,
      "/purposes?app=shop",
    );
    expect(
      Object.fromEntries(purposes.body.purposes.map((row) => [row.purpose, row.enabled])),
    ).toEqual({
      "shop/account": true,
      "shop/newsletter": false,
      "shop/team-notes": false,
      "shop/usage-stats": false,
    });
    const optional = ["shop/newsletter", "shop/usage-stats", "shop/team-notes"];
    for (const purpose of optional) await enable(purpose);
    await switchedOn(optional);

    // The shop learns of the publication by webhook or at its next sync, whichever comes first.
    await env.settle();
    const status = await shop<{ consentedge: { manifest: string; manifestIsCompiled: boolean } }>(
      "/",
    );
    expect(status.body.consentedge.manifest).toMatch(/^sha256:/);
    // The build in the repository carries a placeholder commit, the pushed manifest the real
    // one; they declare the same.
    expect(status.body.consentedge.manifestIsCompiled).toBe(true);

    // The next sign-in: accept the terms, read the privacy notice, hear about the newsletter.
    const alice = await signIn("alice");
    const kinds = alice.prompts.map((prompt) => [prompt.kind, prompt.document ?? prompt.purpose]);
    expect(kinds.toSorted()).toEqual([
      ["acceptance", "terms"],
      ["announcement", "shop/newsletter"],
      ["notice", "privacy_notice"],
    ]);
    const terms = alice.prompts.find((prompt) => prompt.kind === "acceptance");
    expect(terms).toMatchObject({
      for: ALICE,
      cause: "first",
      revision: 1,
      policy: published.find((row) => row.version.document === "terms")?.id,
    });
    // The text comes from the build, variables resolved.
    expect(terms?.sections?.[0]?.text).toContain("Example Shop Ltd keeps your name");
    expect(alice.prompts.find((prompt) => prompt.kind === "announcement")?.section?.text).toContain(
      "sends you product news",
    );

    // Until the terms are accepted the account is off, and nothing can be stored for it.
    const refused = await shop("/account", {
      method: "PUT",
      token: alice.token,
      body: { name: "Alice", email: "alice@example.org" },
    });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ purpose: "shop/account", reason: "terms_not_accepted" });

    expect(
      (await shop("/prompts/accept", { token: alice.token, body: { document: "terms" } })).status,
    ).toBe(201);
    const stored = await shop<{ dropped: string[] }>("/account", {
      method: "PUT",
      token: alice.token,
      body: { name: "Alice", email: "alice@example.org", birthday: "1990-01-01" },
    });
    expect(stored.status).toBe(200);
    // A field the route is not declared to collect is dropped.
    expect(stored.body.dropped).toEqual(["birthday"]);

    // The newsletter stays off until Alice switches it on.
    const topics = { method: "PUT", token: alice.token, body: { topics: ["offers"] } };
    expect((await shop("/newsletter", topics)).body).toMatchObject({ reason: "consent_missing" });
    expect(
      (
        await shop("/prompts/consent", {
          token: alice.token,
          body: { purpose: "shop/newsletter", granted: true },
        })
      ).status,
    ).toBe(201);
    expect((await shop("/newsletter", topics)).status).toBe(200);
    expect(
      (
        await shop("/prompts/seen", {
          token: alice.token,
          body: { purposes: ["shop/newsletter"], documents: ["privacy_notice"] },
        })
      ).status,
    ).toBe(204);
    expect(
      (await shop<{ prompts: ShopPrompt[] }>("/prompts", { token: alice.token })).body.prompts,
    ).toEqual([]);

    // What Alice did in the shop reaches core's records.
    await env.settle();
    const events = await records(ALICE);
    expect(events.map((event) => [event.type, event.origin]).toSorted()).toEqual([
      ["accepted", "app"],
      ["granted", "app"],
      ["notice_shown", "app"],
    ]);
    expect(JSON.stringify(events)).not.toContain("alice@example.org");
  });

  test("an editorial change is published without asking anyone again", async () => {
    explain();
    env.project.edit(
      "privacy/sections/account.md",
      "to handle your orders",
      "to process your orders",
    );
    env.project.edit("privacy/consentedge.yaml", "tier: additive", "tier: editorial");

    // The pull request: the build has to be redone, and the check compares with what core has
    // published.
    expect((await env.project.cli(["build", "--check"])).code).toBe(1);
    expect((await env.project.cli(["build"])).code).toBe(0);
    const checked = await env.project.cli(["check", "--json"], { job: pullRequestJob() });
    expect(checked.code).toBe(0);
    expect(JSON.parse(checked.stdout)).toMatchObject({
      ok: true,
      base: { source: "core" },
      tier: { declared: "editorial", minimum: "editorial" },
    });

    await release("2222222");
    const terms = (await versions("published")).filter((row) => row.version.document === "terms");
    expect(terms.map((row) => [row.tier, row.revision])).toEqual([
      ["additive", 1],
      ["editorial", 1],
    ]);

    // The next sign-in: nothing to accept, nothing to read again, everything still on.
    const alice = await signIn("alice");
    expect(alice.prompts).toEqual([]);
    expect((await shop("/account", { token: alice.token })).status).toBe(200);
    expect((await shop("/newsletter", { token: alice.token })).status).toBe(200);
  });

  test("an additive change announces the new optional purpose, which starts off", async () => {
    explain();
    env.project.write(
      "privacy/purposes/recommendations.yaml",
      [
        "class: personal",
        "owner: person",
        "instrument: consent",
        "optional: true",
        "revision: 1",
        "data:",
        "  order.history: [use]",
        "retention: P1Y",
        "routes:",
        "  - /recommendations",
        "section: sections/recommendations.md",
        "",
      ].join("\n"),
    );
    env.project.write(
      "privacy/sections/recommendations.md",
      "## Recommendations\n\nIf you agree, we suggest products based on what you ordered before.\n",
    );
    expect((await env.project.cli(["build"])).code).toBe(0);

    // Declared too low: the check fails and says what the change requires.
    const tooLow = await env.project.cli(["check"], { job: pullRequestJob() });
    expect(tooLow.code).toBe(1);
    expect(tooLow.stdout).toContain("shop/recommendations: new purpose");
    expect(tooLow.stdout).toMatch(/Minimum tier:\s+additive/);
    // And core refuses the push all the same.
    const refused = await env.project.cli(["push", "--commit", "3333333"], { job: mainJob() });
    expect(refused.code).toBe(4);
    expect(refused.stderr).toContain("HTTP 422");
    expect(await versions("pending")).toEqual([]);

    env.project.edit("privacy/consentedge.yaml", "tier: editorial", "tier: additive");
    expect((await env.project.cli(["check"], { job: pullRequestJob() })).code).toBe(0);
    await release("3333333");

    // A new optional purpose starts switched off, in core and in the shop alike: nothing is
    // announced, and the shop refuses a consent to it.
    const early = await signIn("alice");
    expect(early.prompts.filter((prompt) => prompt.kind === "announcement")).toEqual([]);
    expect(
      (
        await shop("/prompts/consent", {
          token: early.token,
          body: { purpose: "shop/recommendations", granted: true },
        })
      ).body,
    ).toMatchObject({ status: 409, code: "purpose_disabled" });

    // The deployer switches it on in the admin dashboard; the shop learns of it from core.
    await enable("shop/recommendations");
    await switchedOn(["shop/recommendations"]);

    const alice = await signIn("alice");
    const notice = (await versions("published")).findLast(
      (row) => row.version.document === "privacy_notice",
    );
    expect(notice).toMatchObject({ tier: "additive" });
    expect(alice.prompts).toEqual([
      {
        kind: "announcement",
        for: ALICE,
        purpose: "shop/recommendations",
        revision: 1,
        section: {
          hash: expect.stringMatching(/^sha256:/),
          path: "sections/recommendations.md",
          text: "## Recommendations\n\nIf you agree, we suggest products based on what you ordered before.",
        },
      },
      // The privacy notice changed by more than its wording: it is shown again, not accepted.
      {
        kind: "notice",
        cause: "changed",
        for: ALICE,
        document: "privacy_notice",
        policy: notice?.id,
        tier: "additive",
      },
    ]);
    // Told, not opted in.
    expect(decision(await myData(alice.token), "shop/recommendations")).toMatchObject({
      entitled: false,
      reason: "consent_missing",
    });
    await shop("/prompts/seen", {
      token: alice.token,
      body: { purposes: ["shop/recommendations"], documents: ["privacy_notice"] },
    });
    expect((await signIn("alice")).prompts).toEqual([]);
  });

  test("a breaking change switches the purpose off until the customer consents again", async () => {
    explain();
    // The newsletter is from now on sent through a mailing provider.
    env.project.edit(
      "privacy/purposes/newsletter.yaml",
      "  contact.email: [use]",
      "  contact.email: [use, share]",
    );
    env.project.edit(
      "privacy/purposes/newsletter.yaml",
      "retention: P2Y",
      "recipients: [mailer]\nretention: P2Y",
    );
    env.project.edit(
      "privacy/sections/newsletter.md",
      "on the topics you choose.",
      "on the topics you choose. Our mailing provider receives your address to deliver them.",
    );
    expect((await env.project.cli(["build"])).code).toBe(0);

    // Declared as additive: too low for a consent-based purpose.
    const tooLow = await env.project.cli(["check"], { job: pullRequestJob() });
    expect(tooLow.code).toBe(1);
    expect(tooLow.stdout).toMatch(/Minimum tier:\s+breaking/);
    // Declared as breaking, but the revision was not raised.
    env.project.edit("privacy/consentedge.yaml", "tier: additive", "tier: breaking");
    const noRevision = await env.project.cli(["check"], { job: pullRequestJob() });
    expect(noRevision.code).toBe(1);
    expect(noRevision.stdout).toContain("its revision must be raised above 1");
    env.project.edit("privacy/purposes/newsletter.yaml", "revision: 1", "revision: 2");
    expect((await env.project.cli(["build"])).code).toBe(0);
    const checked = await env.project.cli(["check", "--json"], { job: pullRequestJob() });
    expect(checked.code).toBe(0);
    expect(JSON.parse(checked.stdout)).toMatchObject({
      tier: { declared: "breaking", minimum: "breaking" },
    });

    // Until it is published, the old consent holds.
    const before = await signIn("alice");
    expect((await shop("/newsletter", { token: before.token })).status).toBe(200);

    await release("4444444");
    const published = await versions("published");
    const latest = (document: string) =>
      published.findLast((row) => row.version.document === document);
    // The notice, which holds the newsletter's text, has a new revision; the terms do not.
    expect(latest("privacy_notice")).toMatchObject({ tier: "breaking", revision: 2 });
    expect(latest("terms")).toMatchObject({ tier: "editorial", revision: 1 });

    const alice = await signIn("alice");
    expect((await shop("/newsletter", { token: alice.token })).body).toMatchObject({
      purpose: "shop/newsletter",
      reason: "consent_outdated",
    });
    // Asked again for the consent, and shown the notice that changed with it.
    expect(alice.prompts).toHaveLength(2);
    expect(alice.prompts[1]).toMatchObject({
      kind: "notice",
      cause: "changed",
      document: "privacy_notice",
      policy: latest("privacy_notice")?.id,
      tier: "breaking",
    });
    expect(alice.prompts[0]).toMatchObject({
      kind: "consent",
      cause: "revised",
      for: ALICE,
      purpose: "shop/newsletter",
      revision: 2,
    });
    expect(alice.prompts[0]?.section?.text).toContain("Our mailing provider receives your address");

    await shop("/prompts/consent", {
      token: alice.token,
      body: { purpose: "shop/newsletter", granted: true },
    });
    expect((await shop("/newsletter", { token: alice.token })).status).toBe(200);
    await shop("/prompts/seen", { token: alice.token, body: { documents: ["privacy_notice"] } });
    expect((await signIn("alice")).prompts).toEqual([]);
    await env.settle();
    expect(
      (await records(ALICE)).filter((event) => event.type === "granted").map((e) => e.revision),
    ).toEqual([1, 2]);
  });

  test("an administrator accepts a document for the company in the privacy centre", async () => {
    explain();
    const olga = await signIn("olga", { org: "acme", orgAdmin: true });
    expect(olga.prompts).toContainEqual(
      expect.objectContaining({
        kind: "acceptance",
        for: ACME,
        document: "data_use",
        cause: "first",
      }),
    );
    expect((await shop("/team/notes", { token: olga.token })).body).toMatchObject({
      purpose: "shop/team-notes",
      reason: "organisation_not_accepted",
    });

    const centre = await openPrivacyCentre(olga.token);
    expect(centre.session).toMatchObject({ subject: "person:shop/olga", org: ACME });
    expect(centre.session.authority).toContain("terms.accept");
    type Documents = {
      documents: { id: string; document: string; organisation: { acceptance: string } | null }[];
    };
    const dataUse = (await centre.call<Documents>("/documents")).body.documents.find(
      (document) => document.document === "data_use",
    );
    expect(dataUse?.organisation).toMatchObject({ subject: ACME, acceptance: "none" });
    const accepted = await centre.call("/acceptances", {
      body: { policy: dataUse?.id, subject: ACME },
    });
    expect(accepted.status).toBe(201);

    // Core tells the shop (sync.poke); the shop syncs and the feature is on for the company.
    const note = { token: olga.token, body: { note: "Deliver to the back door." } };
    await until(
      async () => (await shop("/team/notes", note)).status === 201,
      "team notes to be on",
    );
    expect(await records(ACME)).toEqual([
      expect.objectContaining({
        type: "accepted",
        subject: ACME,
        actor: "person:shop/olga",
        document: "data_use",
        origin: "core",
      }),
    ]);

    // A member who does not administer the company's account uses the notes, but cannot accept
    // for the company: the shop does not vouch for that.
    const mia = await signIn("mia", { org: "acme" });
    const notes = await shop<{ notes: { note: string }[] }>("/team/notes", { token: mia.token });
    expect(notes.body.notes.map((entry) => entry.note)).toEqual(["Deliver to the back door."]);
    expect(mia.prompts.filter((prompt) => prompt.for === ACME)).toEqual([]);
    const member = await openPrivacyCentre(mia.token);
    expect(member.session.authority).not.toContain("terms.accept");
    expect(
      (await member.call("/acceptances", { body: { policy: dataUse?.id, subject: ACME } })).body,
    ).toMatchObject({ status: 403, code: "missing_authority" });
    // Someone outside the company has no notes.
    const alice = await signIn("alice");
    expect((await shop("/team/notes", { token: alice.token })).status).toBe(403);
  });

  test("the shop keeps answering while core is unreachable, and core catches up afterwards", async () => {
    explain();
    const alice = await signIn("alice");
    await env.core.stop();
    await expect(fetch(`${CORE_ORIGIN}/`)).rejects.toThrow("fetch failed");

    // Sign-in works and lists what a new customer has to be asked, from the shop's own state.
    const bob = await signIn("bob");
    expect(
      bob.prompts.map((prompt) => [prompt.kind, prompt.document ?? prompt.purpose]).toSorted(),
    ).toEqual([
      ["acceptance", "terms"],
      ["announcement", "shop/newsletter"],
      ["announcement", "shop/recommendations"],
      ["notice", "privacy_notice"],
    ]);
    // Acceptance and consent apply at once.
    expect(
      (await shop("/prompts/accept", { token: bob.token, body: { document: "terms" } })).status,
    ).toBe(201);
    expect(
      (
        await shop("/account", {
          method: "PUT",
          token: bob.token,
          body: { name: "Bob", email: "bob@example.org" },
        })
      ).status,
    ).toBe(200);
    expect((await shop("/newsletter", { token: bob.token })).status).toBe(403);
    expect(
      (
        await shop("/prompts/consent", {
          token: bob.token,
          body: { purpose: "shop/newsletter", granted: true },
        })
      ).status,
    ).toBe(201);
    expect(
      (await shop("/newsletter", { method: "PUT", token: bob.token, body: { topics: ["shoes"] } }))
        .status,
    ).toBe(200);
    expect((await myData(bob.token)).features["newsletter"]).toBe(true);

    // Entitlement checks of existing customers keep being answered, yes and no alike.
    expect((await shop("/account", { token: alice.token })).status).toBe(200);
    expect((await shop("/newsletter", { token: alice.token })).status).toBe(200);
    expect(decision(await myData(alice.token), "shop/recommendations")?.entitled).toBe(false);
    // The link into the privacy centre is made without core, too.
    expect((await shop("/privacy-centre", { token: bob.token })).status).toBe(200);

    // The background run fails quietly and loses nothing.
    await env.app.runScheduled();
    await sleep(1500);
    const waiting = await shop<{ consentedge: { outbox: { pending: number } } }>("/");
    expect(waiting.body.consentedge.outbox.pending).toBe(2);
    expect((await shop("/newsletter", { token: bob.token })).status).toBe(200);

    // Core returns, with its database as it was. The next run delivers what waited.
    await env.core.start();
    expect(await records(BOB)).toEqual([]);
    await env.settle();
    expect((await records(BOB)).map((event) => [event.type, event.origin]).toSorted()).toEqual([
      ["accepted", "app"],
      ["granted", "app"],
    ]);
    const after = await shop<{ consentedge: { outbox: { pending: number; rejected: number } } }>(
      "/",
    );
    expect(after.body.consentedge.outbox).toEqual({ pending: 0, retrying: 0, rejected: 0 });
  });

  test("a withdrawal in the privacy centre switches the feature off and deletes its data", async () => {
    explain();
    const bob = await signIn("bob");
    expect((await myData(bob.token)).stores["d1:newsletter"]).toMatchObject({ topics: ["shoes"] });

    const centre = await openPrivacyCentre(bob.token);
    type Choices = {
      purposes: { purpose: string; grant: { state: string } | null; canChange: boolean }[];
    };
    const before = (await centre.call<Choices>("/choices")).body.purposes.find(
      (choice) => choice.purpose === "shop/newsletter",
    );
    expect(before).toMatchObject({ grant: { state: "granted" }, canChange: true });
    const withdrawn = await centre.call("/choices", {
      body: { purpose: "shop/newsletter", granted: false },
    });
    expect(withdrawn.status).toBe(201);

    // Core pokes the shop; the shop syncs. No scheduled run is triggered here.
    await until(
      async () => (await shop("/newsletter", { token: bob.token })).status === 403,
      "the newsletter to be switched off",
    );
    expect((await shop("/newsletter", { token: bob.token })).body).toMatchObject({
      purpose: "shop/newsletter",
      reason: "consent_withdrawn",
    });
    const data = await myData(bob.token);
    expect(data.features["newsletter"]).toBe(false);
    // What was stored only for the newsletter is gone; the account is untouched.
    expect(data.stores["d1:newsletter"]).toBeNull();
    expect(data.stores["d1:accounts"]).toMatchObject({ name: "Bob", email: "bob@example.org" });
    // Nothing can be stored for it any more, and nobody is asked again.
    expect(
      (await shop("/newsletter", { method: "PUT", token: bob.token, body: { topics: ["hats"] } }))
        .status,
    ).toBe(403);
    expect(
      (await signIn("bob")).prompts.filter((prompt) => prompt.purpose === "shop/newsletter"),
    ).toEqual([]);
    // Other customers are not affected.
    const alice = await signIn("alice");
    expect((await shop("/newsletter", { token: alice.token })).status).toBe(200);
  });

  test("an objection in the privacy centre stops a purpose that runs on a legitimate interest", async () => {
    explain();
    const alice = await signIn("alice");
    for (const path of ["/shoes", "/hats"]) {
      expect((await shop("/page-views", { token: alice.token, body: { path } })).status).toBe(204);
    }
    expect((await myData(alice.token)).stores["d1:page_views"]).toHaveLength(2);

    const centre = await openPrivacyCentre(alice.token);
    type Choices = { purposes: { purpose: string; canObject: boolean; canChange: boolean }[] };
    const stats = (await centre.call<Choices>("/choices")).body.purposes.find(
      (choice) => choice.purpose === "shop/usage-stats",
    );
    expect(stats).toMatchObject({ canObject: true, canChange: false });
    expect(
      (await centre.call("/objections", { body: { purpose: "shop/usage-stats" } })).status,
    ).toBe(201);

    const view = { token: alice.token, body: { path: "/coats" } };
    await until(
      async () => (await shop("/page-views", view)).status === 403,
      "the statistics to be switched off",
    );
    expect((await shop("/page-views", view)).body).toMatchObject({ reason: "objected" });
    expect((await myData(alice.token)).stores["d1:page_views"]).toEqual([]);
  });

  test("records are exported, and export and erasure requests are brokered to the shop", async () => {
    explain();
    // The admin API exports everything core holds about a subject.
    const exported = await admin<{
      subject: string;
      app: string;
      events: StoredEvent[];
      grants: { purpose: string; state: string }[];
    }>(env.issuer, `/export?subject=${encodeURIComponent(BOB)}&app=shop`);
    expect(exported.status).toBe(200);
    expect(exported.body).toMatchObject({ subject: BOB, app: "shop" });
    expect(exported.body.events.map((event) => [event.type, event.origin]).toSorted()).toEqual([
      ["accepted", "app"],
      ["granted", "app"],
      ["withdrawn", "core"],
    ]);
    expect(exported.body.grants).toContainEqual(
      expect.objectContaining({ purpose: "shop/newsletter", state: "withdrawn" }),
    );

    // Bob asks for a copy of his data in the privacy centre.
    type Filed = { request: { id: string; status: string; deadline: string; createdAt: string } };
    type Followed = {
      request: Filed["request"] & {
        completedAt: string | null;
        overdue: boolean;
        download?: { url: string; expiresAt: string };
      };
    };
    const bob = await signIn("bob");
    const centre = await openPrivacyCentre(bob.token);
    const filed = await centre.call<Filed>("/requests", { body: { kind: "export" } });
    expect(filed.status).toBe(201);
    const { id, deadline, createdAt } = filed.body.request;
    // One calendar month to answer.
    const due = new Date(createdAt);
    due.setUTCMonth(due.getUTCMonth() + 1);
    expect(Math.abs(Date.parse(deadline) - due.getTime())).toBeLessThan(3 * 86_400_000);
    expect(Date.parse(deadline) - Date.parse(createdAt)).toBeGreaterThan(27 * 86_400_000);

    // Core hands the request to the shop; the shop gathers the data and reports back.
    let followed: Followed["request"] | undefined;
    await until(async () => {
      followed = (await centre.call<Followed>(`/requests/${id}`)).body.request;
      return followed.status === "completed" && followed.download !== undefined;
    }, "the export to be completed");
    expect(followed).toMatchObject({ id, deadline, overdue: false });
    expect(Date.parse(followed?.completedAt ?? "")).toBeLessThan(Date.parse(deadline));

    // The download is the shop's: core brokers the request and never holds the data.
    const url = followed?.download?.url ?? "";
    expect(url.startsWith(`${APP_ORIGIN}/exports/${id}?key=`)).toBe(true);
    const bundle = (await (await fetch(url)).json()) as {
      subject: string;
      stores: Record<string, unknown>;
      records: StoredEvent[];
    };
    expect(bundle.subject).toBe(BOB);
    expect(bundle.stores["d1:accounts"]).toMatchObject({ name: "Bob", email: "bob@example.org" });
    expect(bundle.stores["d1:newsletter"]).toBeNull();
    expect(bundle.records.map((event) => event.type)).toContain("withdrawn");
    expect((await fetch(url.replace(/key=.*/, "key=wrong"))).status).toBe(404);

    // The request, its deadline and its completion are on record.
    const onRecord = await admin<Followed>(env.issuer, `/requests/${id}`);
    expect(onRecord.body.request).toMatchObject({ status: "completed", deadline, overdue: false });
    const events = await records(BOB);
    expect(events.find((event) => event.type === "request_export")).toMatchObject({
      request: id,
      deadline,
      actor: BOB,
      origin: "core",
    });
    expect(events.find((event) => event.type === "request_completed")).toMatchObject({
      request: id,
      origin: "core",
    });

    // Alice has the data of one purpose erased; the rest stays.
    const alice = await signIn("alice");
    expect((await myData(alice.token)).stores["d1:newsletter"]).not.toBeNull();
    const aliceCentre = await openPrivacyCentre(alice.token);
    const erasure = await aliceCentre.call<Filed>("/requests", {
      body: { kind: "erasure", purpose: "shop/newsletter" },
    });
    expect(erasure.status).toBe(201);
    await until(
      async () =>
        (await aliceCentre.call<Followed>(`/requests/${erasure.body.request.id}`)).body.request
          .status === "completed",
      "the erasure to be completed",
    );
    const left = await myData(alice.token);
    expect(left.stores["d1:newsletter"]).toBeNull();
    expect(left.stores["d1:accounts"]).toMatchObject({ name: "Alice" });

    // Bob has everything erased.
    const everything = await centre.call<Filed>("/requests", { body: { kind: "erasure" } });
    expect(everything.status).toBe(201);
    await until(
      async () =>
        (await centre.call<Followed>(`/requests/${everything.body.request.id}`)).body.request
          .status === "completed",
      "the erasure to be completed",
    );
    // His session went with his account.
    expect((await shop("/my-data", { token: bob.token })).status).toBe(401);
    expect((await myData((await signIn("bob")).token)).stores["d1:accounts"]).toBeNull();
    // The consent records stay: they are the proof of what was agreed and when.
    expect((await records(BOB)).map((event) => event.type)).toContain("request_erasure");
  });
});
