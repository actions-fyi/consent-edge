import * as v from "valibot";
import { describe, expect, test } from "vitest";
import {
  buildPath,
  compareDeclarations,
  deletionFor,
  deletionGuidance,
  DeletionRuleSchema,
  DeletionTaskDoneResponseSchema,
  DeletionTaskDoneWebhookSchema,
  deletionTaskId,
  DeletionTaskSchema,
  DeletionTasksListResponseSchema,
  DeletionTasksRequestSchema,
  DeletionTasksResponseSchema,
  erasureProgress,
  formatDeletionRule,
  formatPrivacyMd,
  hashCanonical,
  holdingKey,
  HoldingSchema,
  HoldingsDocumentSchema,
  parseDeletionRule,
  parsePrivacyMd,
  RequestStatusReportResponseSchema,
  RequestStatusReportSchema,
  ROUTES,
  WaitingReportResponseSchema,
  WaitingReportSchema,
  WebhookSchema,
  type DeletionTaskInput,
} from "../src/index.ts";
import { at, examplePolicy, h, policyOf, snapshots } from "./fixtures.ts";

const CRM = [
  "id: crm",
  "optional: true",
  "owner: person",
  "category: marketing",
  "hosts: api.crm.example, *.mail.example",
  'deletion: host api.crm.example = manual "Delete the contact in the CRM by its reference."',
  'deletion: host *.mail.example = user "Unsubscribe in your mail settings." https://mail.example/settings',
  'deletion: store archive-* = manual "Ask operations to purge the archive row."',
].join("\n");

describe("deletion rules in PRIVACY.md (§3)", () => {
  test("a rule names a host or a store, how deletion happens, a text and for the user a link", () => {
    expect(parseDeletionRule('host api.crm.example = manual "Delete the contact."')).toEqual({
      kind: "host",
      pattern: "api.crm.example",
      how: "manual",
      text: "Delete the contact.",
    });
    const user = parseDeletionRule(
      'store legacy-*  =  user "Remove your profile yourself."   https://crm.example/me',
    );
    expect(user).toEqual({
      kind: "store",
      pattern: "legacy-*",
      how: "user",
      text: "Remove your profile yourself.",
      link: "https://crm.example/me",
    });
    if (typeof user === "string") throw new Error(user);
    expect(formatDeletionRule(user)).toBe(
      'store legacy-* = user "Remove your profile yourself." https://crm.example/me',
    );
    expect(parseDeletionRule(formatDeletionRule(user))).toEqual(user);
  });

  test("what is malformed is refused, and the message never repeats the text", () => {
    for (const line of [
      "host api.crm.example manual",
      'queue jobs = manual "x"',
      'host api.crm.example = automatic "x"',
      'host https://crm.example = manual "x"',
      'host api.crm.example = manual ""',
      'host api.crm.example = manual "   "',
      'host api.crm.example = manual "Write to {{contact.email}}."',
      'host api.crm.example = manual "x" https://crm.example/',
      'host api.crm.example = user "x" http://crm.example/',
      'host api.crm.example = user "x" https://user:pw@crm.example/',
      'host api.crm.example = user "x" not-a-link',
      'store a,b = manual "x"',
      `host api.crm.example = manual "${"x".repeat(2001)}"`,
    ]) {
      const result = parseDeletionRule(line);
      expect(typeof result, line).toBe("string");
      expect(result).not.toContain("xxxx");
    }
    expect(
      v.is(DeletionRuleSchema, { kind: "host", pattern: "a.example", how: "manual", text: "x" }),
    ).toBe(true);
    expect(
      v.is(DeletionRuleSchema, {
        kind: "host",
        pattern: "a.example",
        how: "manual",
        text: "x",
        link: "https://a.example/",
      }),
    ).toBe(false);
    expect(
      v.is(DeletionRuleSchema, { kind: "host", pattern: "a,b", how: "manual", text: "x" }),
    ).toBe(false);
    expect(
      v.is(DeletionRuleSchema, { kind: "store", pattern: "t", how: "user", text: "two\nlines" }),
    ).toBe(false);
  });

  test("rules are parsed into the declaration, sorted, and written back", () => {
    const policy = examplePolicy(policyOf([CRM]));
    expect(policy.declarations[0]?.deletion).toEqual([
      {
        kind: "host",
        pattern: "*.mail.example",
        how: "user",
        text: "Unsubscribe in your mail settings.",
        link: "https://mail.example/settings",
      },
      {
        kind: "host",
        pattern: "api.crm.example",
        how: "manual",
        text: "Delete the contact in the CRM by its reference.",
      },
      {
        kind: "store",
        pattern: "archive-*",
        how: "manual",
        text: "Ask operations to purge the archive row.",
      },
    ]);
    const written = formatPrivacyMd(policy);
    expect(written).toContain(
      'deletion: host *.mail.example = user "Unsubscribe in your mail settings." https://mail.example/settings',
    );
    expect(examplePolicy(written)).toEqual(policy);
  });

  test("errors carry their line; one rule per target; a host rule names a declared host", () => {
    const codes = (attributes: string): string[] => {
      const result = parsePrivacyMd(policyOf([attributes]));
      return result.ok ? [] : result.issues.map((issue) => `${issue.code}@${issue.line}`);
    };
    const base = "id: a\noptional: false\nowner: person\nhosts: *.crm.example";
    expect(codes(`${base}\ndeletion: host api.crm.example = manual "x"`)).toEqual([]);
    expect(codes(`${base}\ndeletion: host *.eu.crm.example = manual "x"`)).toEqual([]);
    expect(codes(`${base}\ndeletion: host nothing`)).toEqual(["invalid_value@13"]);
    expect(
      codes(
        `${base}\ndeletion: store t = manual "x"\ndeletion: store t = user "y" https://a.example/`,
      ),
    ).toEqual(["duplicate_attribute@14"]);
    expect(codes(`${base}\ndeletion: host crm.example = manual "x"`)).toEqual([
      "deletion_host_not_declared@8",
    ]);
    expect(codes(`${base}\ndeletion: host *.example = manual "x"`)).toEqual([
      "deletion_host_not_declared@8",
    ]);
  });

  test("a change of how deletion happens is additive, a change of the wording editorial", async () => {
    const compare = async (before: string, after: string) =>
      compareDeclarations(
        await snapshots(
          policyOf([`id: a\noptional: true\nowner: person\ncategory: marketing\n${before}`]),
        ),
        await snapshots(
          policyOf([`id: a\noptional: true\nowner: person\ncategory: marketing\n${after}`]),
        ),
      );
    const manual = 'deletion: store t = manual "Purge the row."';
    const added = await compare("", manual);
    expect(added.tier).toBe("additive");
    expect(added.reasons).toEqual([
      { tier: "additive", code: "deletion_changed", declaration: "a", subject: "store t" },
    ]);
    expect(added.errors).toEqual([]);
    expect((await compare(manual, "")).reasons.map((reason) => reason.code)).toEqual([
      "deletion_changed",
    ]);
    expect(
      (await compare(manual, 'deletion: store t = user "Purge the row."')).reasons.map(
        (reason) => reason.code,
      ),
    ).toEqual(["deletion_changed"]);
    const reworded = await compare(manual, 'deletion: store t = manual "Purge the row today."');
    expect(reworded.tier).toBe("editorial");
    expect(reworded.reasons.map((reason) => reason.code)).toEqual(["deletion_text_changed"]);
    expect(
      (
        await compare(
          'deletion: store t = user "Do it."',
          'deletion: store t = user "Do it." https://a.example/',
        )
      ).reasons.map((reason) => reason.code),
    ).toEqual(["deletion_text_changed"]);
    expect((await compare(manual, manual)).changed).toBe(false);
  });
});

describe("how the data at a target is deleted (§3)", () => {
  const declaration = examplePolicy(policyOf([CRM])).declarations[0] ?? { deletion: [] };

  test("the most specific matching rule decides", () => {
    expect(deletionFor(declaration, { kind: "host", name: "api.crm.example" })).toMatchObject({
      how: "manual",
      rule: { pattern: "api.crm.example" },
    });
    expect(deletionFor(declaration, { kind: "host", name: "EU.Mail.Example:443" })).toMatchObject({
      how: "user",
      rule: { link: "https://mail.example/settings" },
    });
    expect(deletionFor(declaration, { kind: "store", name: "archive-2026" })).toMatchObject({
      how: "manual",
    });
  });

  test("a store no rule names is deleted by the SDK; a host no rule names is a manual step", () => {
    expect(deletionFor(declaration, { kind: "store", name: "sessions" })).toEqual({
      how: "automatic",
    });
    expect(deletionFor(declaration, { kind: "host", name: "other.example" })).toEqual({
      how: "manual",
    });
    expect(deletionFor({}, { kind: "host", name: "203.0.113.7" })).toEqual({ how: "manual" });
    // A rule for a host never decides a store of the same name.
    expect(deletionFor(declaration, { kind: "store", name: "api.crm.example" })).toEqual({
      how: "automatic",
    });
  });

  test("user guidance comes from the policy alone, for the declarations concerned", () => {
    const declarations = [
      ...examplePolicy(policyOf([CRM])).declarations,
      ...examplePolicy().declarations,
    ];
    expect(deletionGuidance(declarations, ["crm"])).toEqual([
      {
        declaration: "crm",
        kind: "host",
        pattern: "*.mail.example",
        text: "Unsubscribe in your mail settings.",
        link: "https://mail.example/settings",
      },
    ]);
    expect(deletionGuidance(declarations, ["account"])).toEqual([]);
    expect(deletionGuidance(declarations, "all").map((entry) => entry.declaration)).toEqual([
      "crm",
      "performance-tracking",
    ]);
  });
});

describe("holdings (§7)", () => {
  const holding = {
    subject: "person:example/8841",
    declaration: "crm",
    target: { kind: "host", name: "api.crm.example" },
    ref: "contact/5512",
    heldAt: at(0),
  };

  test("a holding names the owner, the declaration, the target, a reference and the time", () => {
    expect(v.is(HoldingSchema, holding)).toBe(true);
    expect(
      v.is(HoldingSchema, { ...holding, target: { kind: "store", name: "kv:SESSIONS" } }),
    ).toBe(true);
    for (const member of ["subject", "declaration", "target", "ref", "heldAt"] as const) {
      const { [member]: _removed, ...rest } = holding;
      expect(v.is(HoldingSchema, rest), member).toBe(false);
    }
  });

  test("never the value: unknown members, odd targets and control characters are refused", () => {
    expect(v.is(HoldingSchema, { ...holding, value: "ada@example.org" })).toBe(false);
    expect(
      v.is(HoldingSchema, { ...holding, target: { kind: "host", name: "API.crm.example" } }),
    ).toBe(false);
    expect(v.is(HoldingSchema, { ...holding, target: { kind: "host", name: "203.0.113.7" } })).toBe(
      false,
    );
    expect(v.is(HoldingSchema, { ...holding, target: { kind: "store", name: "two words" } })).toBe(
      false,
    );
    expect(v.is(HoldingSchema, { ...holding, target: { kind: "queue", name: "jobs" } })).toBe(
      false,
    );
    expect(v.is(HoldingSchema, { ...holding, ref: "" })).toBe(false);
    expect(v.is(HoldingSchema, { ...holding, ref: "a\nb" })).toBe(false);
    expect(v.is(HoldingSchema, { ...holding, ref: "x".repeat(513) })).toBe(false);
  });

  test("holdings are the same thing by everything but the time", () => {
    const parsed = v.parse(HoldingSchema, holding);
    const later = { ...parsed, heldAt: at(99) };
    expect(holdingKey(parsed)).toBe(holdingKey(later));
    expect(holdingKey(parsed)).not.toBe(holdingKey({ ...parsed, ref: "contact/1" }));
    expect(
      v.is(HoldingsDocumentSchema, {
        v: 0,
        app: "example",
        subject: holding.subject,
        generatedAt: at(1),
        holdings: [holding],
      }),
    ).toBe(true);
  });
});

describe("deletion tasks (§7, §11)", () => {
  const task: DeletionTaskInput = {
    v: 0,
    app: "example",
    subject: "person:example/8841",
    declaration: "crm",
    target: { kind: "host", name: "api.crm.example" },
    ref: "contact/5512",
    instructions: "Delete the contact in the CRM by its reference.",
    cause: "erasure",
    request: "req_8f3a",
    createdAt: at(0),
  };

  test("a task is a holding with the instructions and what caused it", async () => {
    expect(v.is(DeletionTaskSchema, task)).toBe(true);
    const { request: _request, ...withdrawal } = { ...task, cause: "withdrawal" as const };
    expect(v.is(DeletionTaskSchema, withdrawal)).toBe(true);
    // A request is named exactly for an erasure.
    expect(v.is(DeletionTaskSchema, { ...task, cause: "withdrawal" })).toBe(false);
    expect(v.is(DeletionTaskSchema, { ...withdrawal, cause: "erasure" })).toBe(false);
    expect(v.is(DeletionTaskSchema, { ...task, instructions: "" })).toBe(true);
    expect(v.is(DeletionTaskSchema, { ...task, value: "ada@example.org" })).toBe(false);
    expect(await deletionTaskId(task)).toBe(await hashCanonical(task));
    expect(await deletionTaskId(task)).not.toBe(
      await deletionTaskId({ ...task, ref: "contact/1" }),
    );
  });

  test("the app sends tasks, the privacy contact marks them done, the app is told", async () => {
    expect(buildPath(ROUTES.deletionTasks, { app: "example" })).toBe(
      "/v1/apps/example/deletion-tasks",
    );
    expect(buildPath(ROUTES.deletionTaskList, { app: "example" }, { status: "open" })).toBe(
      "/v1/apps/example/deletion-tasks?status=open",
    );
    expect(buildPath(ROUTES.deletionTaskDone, { app: "example", id: h("1") })).toBe(
      `/v1/apps/example/deletion-tasks/${encodeURIComponent(h("1"))}/done`,
    );
    expect(v.is(DeletionTasksRequestSchema, { tasks: [task] })).toBe(true);
    expect(v.is(DeletionTasksRequestSchema, { tasks: [] })).toBe(false);
    const id = await deletionTaskId(task);
    expect(
      v.is(DeletionTasksResponseSchema, {
        results: [
          { id, status: "stored" },
          { id, status: "duplicate" },
          { id, status: "rejected", reason: "unknown_request" },
        ],
      }),
    ).toBe(true);
    const open = { id, task, status: "open", doneAt: null };
    const done = { id, task, status: "done", doneAt: at(60) };
    expect(v.is(DeletionTasksListResponseSchema, { tasks: [open, done], next: null })).toBe(true);
    expect(v.is(DeletionTaskDoneResponseSchema, { task: done })).toBe(true);
    const webhook = {
      v: 0,
      id: "wh_9",
      sentAt: at(61),
      type: "deletion_task.done",
      task: id,
      subject: task.subject,
      declaration: task.declaration,
      target: task.target,
      ref: task.ref,
      doneAt: at(60),
    };
    expect(v.is(DeletionTaskDoneWebhookSchema, webhook)).toBe(true);
    expect(v.is(WebhookSchema, webhook)).toBe(true);
  });

  test("an erasure request completes only when all its tasks are done", () => {
    const open = { status: "open" as const };
    const done = { status: "done" as const };
    expect(erasureProgress({ reported: "in_progress", tasks: [] })).toEqual({
      complete: false,
      waitingFor: "app",
      open: 0,
    });
    // Nothing manual: the app's completion completes the request.
    expect(erasureProgress({ reported: "completed", tasks: [] })).toEqual({
      complete: true,
      waitingFor: null,
      open: 0,
    });
    expect(erasureProgress({ reported: "completed", expected: 2, tasks: [done, open] })).toEqual({
      complete: false,
      waitingFor: "tasks",
      open: 1,
    });
    expect(erasureProgress({ reported: "completed", expected: 2, tasks: [done, done] })).toEqual({
      complete: true,
      waitingFor: null,
      open: 0,
    });
    // Tasks the app made that core does not hold yet: not complete, whatever is done.
    expect(erasureProgress({ reported: "completed", expected: 2, tasks: [done] })).toMatchObject({
      complete: false,
      waitingFor: "app",
    });
    // Done tasks do not complete a request the app has not finished.
    expect(erasureProgress({ reported: "failed", expected: 1, tasks: [done] }).complete).toBe(
      false,
    );
  });

  test("the status report carries the number of tasks; core answers how many are open", () => {
    const report = { id: "req_8f3a", kind: "erasure", status: "completed", tasks: 2 };
    expect(v.is(RequestStatusReportSchema, report)).toBe(true);
    expect(v.is(RequestStatusReportSchema, { ...report, tasks: -1 })).toBe(false);
    expect(
      v.is(RequestStatusReportResponseSchema, {
        id: "req_8f3a",
        kind: "erasure",
        status: "in_progress",
        deadline: at(1000),
        completedAt: null,
        openTasks: 2,
      }),
    ).toBe(true);
  });
});

describe("waiting records (§11)", () => {
  test("a Worker reports how many records wait and since when, and nothing about them", () => {
    expect(buildPath(ROUTES.waiting, { app: "example" })).toBe("/v1/apps/example/waiting");
    const report = { waiting: 3, since: at(-600), reportedAt: at(0) };
    expect(v.is(WaitingReportSchema, report)).toBe(true);
    expect(v.is(WaitingReportSchema, { waiting: 0, since: null, reportedAt: at(0) })).toBe(true);
    expect(v.is(WaitingReportSchema, { ...report, since: null })).toBe(false);
    expect(v.is(WaitingReportSchema, { waiting: 0, since: at(-1), reportedAt: at(0) })).toBe(false);
    expect(v.is(WaitingReportSchema, { ...report, waiting: -1 })).toBe(false);
    expect(v.is(WaitingReportSchema, { ...report, subjects: ["person:example/1"] })).toBe(false);
    expect(v.is(WaitingReportResponseSchema, { ...report, source: "gate" })).toBe(true);
    expect(v.is(WaitingReportResponseSchema, { ...report, source: "core" })).toBe(false);
  });
});
