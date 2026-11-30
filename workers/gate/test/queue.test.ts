import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { DriftReport, Finding } from "@consentedge/schema";
import { beforeEach, expect, test } from "vitest";
import worker from "../src/index.ts";
import type { OutboxMessage } from "../src/outbox.ts";
import { mergeDrift, mergeFindings, retryDelaySeconds } from "../src/queue.ts";
import { core, coreState, setUp } from "./support/harness.ts";

beforeEach(async () => {
  await setUp();
});

/** Runs the consumer of the outbox on messages and reports how each was settled. */
async function consume(bodies: OutboxMessage[], attempts = 1) {
  const batch = createMessageBatch<OutboxMessage>(
    "consentedge-gate-outbox",
    bodies.map((body, index) => ({ id: `m${index}`, timestamp: new Date(), attempts, body })),
  );
  const ctx = createExecutionContext();
  await worker.queue(batch, env, ctx);
  return getQueueResult(batch, ctx);
}

const finding = (name: string, count: number, seenAt: string): Finding => ({
  kind: "cookie",
  decision: "unknown",
  name,
  where: { path: "/", source: "set_cookie" },
  count,
  seenAt,
});

const drift = (path: string, count: number, seenAt: string): DriftReport => ({
  kind: "route_unmapped",
  method: "GET",
  path,
  declarations: [],
  policyVersion: 1,
  count,
  seenAt,
});

test("findings of one batch are merged and sent to core in one request", async () => {
  const result = await consume([
    {
      kind: "findings",
      findings: [
        finding("a", 2, "2026-11-30T10:00:00.000Z"),
        finding("b", 1, "2026-11-30T10:00:00.000Z"),
      ],
    },
    { kind: "findings", findings: [finding("a", 3, "2026-11-30T10:05:00.000Z")] },
    {
      kind: "drift",
      reports: [
        drift("/x", 1, "2026-11-30T10:00:00.000Z"),
        drift("/x", 4, "2026-11-30T09:00:00.000Z"),
      ],
    },
    {
      kind: "csp",
      reports: [{ directive: "connect-src", host: "t.example", page: "/", enforced: false }],
      receivedAt: "2026-11-30T10:00:00.000Z",
    },
    {
      kind: "csp",
      reports: [{ directive: "img-src", host: "i.example", page: "/a", enforced: true }],
      receivedAt: "2026-11-30T10:01:00.000Z",
    },
  ]);
  expect(result.explicitAcks.toSorted()).toEqual(["m0", "m1", "m2", "m3", "m4"]);
  expect(result.retryMessages).toEqual([]);
  const state = await coreState();
  expect(state.findings).toEqual([
    finding("a", 5, "2026-11-30T10:05:00.000Z"),
    finding("b", 1, "2026-11-30T10:00:00.000Z"),
  ]);
  expect(state.drift).toEqual([drift("/x", 5, "2026-11-30T10:00:00.000Z")]);
  expect(state.csp).toEqual([
    {
      reports: [
        { directive: "connect-src", host: "t.example", page: "/", enforced: false },
        { directive: "img-src", host: "i.example", page: "/a", enforced: true },
      ],
      receivedAt: "2026-11-30T10:01:00.000Z",
    },
  ]);
  const posts = state.requests.filter((request) => request.method === "POST");
  expect(posts.map((request) => request.path)).toEqual([
    "/v1/apps/example/findings",
    "/v1/apps/example/drift",
    "/v1/apps/example/csp-reports",
  ]);
});

test("what core cannot take now is retried, and delivered when core is back", async () => {
  const message: OutboxMessage = {
    kind: "findings",
    findings: [finding("a", 1, "2026-11-30T10:00:00.000Z")],
  };
  await core({ fail: 1 });
  const first = await consume([message]);
  expect(first.explicitAcks).toEqual([]);
  expect(first.retryMessages.map((retried) => retried.msgId)).toEqual(["m0"]);
  expect((await coreState()).findings).toEqual([]);

  const second = await consume([message], 2);
  expect(second.explicitAcks).toEqual(["m0"]);
  expect((await coreState()).findings).toHaveLength(1);
});

test("a later attempt waits longer", async () => {
  await core({ fail: 1 });
  const result = await consume(
    [{ kind: "findings", findings: [finding("a", 1, "2026-11-30T10:00:00.000Z")] }],
    3,
  );
  expect(result.retryMessages.map((message) => message.msgId)).toEqual(["m0"]);
  expect([1, 2, 3, 4, 12, 40].map(retryDelaySeconds)).toEqual([0, 5, 10, 20, 900, 900]);
});

test("what core refuses for good is dropped, not retried for ever", async () => {
  const result = await consume([
    // Not a finding: core answers 400.
    { kind: "findings", findings: [{ ...finding("a", 1, "2026-11-30T10:00:00.000Z"), count: 0 }] },
  ]);
  expect(result.explicitAcks).toEqual(["m0"]);
  expect(result.retryMessages).toEqual([]);
});

test("a withdrawal is delivered as an event", async () => {
  const result = await consume([
    {
      kind: "events",
      events: [
        {
          v: 0,
          type: "withdrawn",
          app: "example",
          subject: "device:abc",
          occurredAt: "2026-11-30T10:00:00.000Z",
          origin: "gate",
          declarations: ["newsletter"],
        },
      ],
    },
  ]);
  expect(result.explicitAcks).toEqual(["m0"]);
  const state = await coreState();
  expect(state.events).toHaveLength(1);
  expect(state.events[0]).toMatchObject({ type: "withdrawn", subject: "device:abc" });
});

test("merging keeps the latest time and adds the counts", () => {
  expect(
    mergeFindings([
      finding("a", 1, "2026-11-30T10:00:00.000Z"),
      finding("a", 1, "2026-11-30T09:00:00.000Z"),
      { ...finding("a", 1, "2026-11-30T09:00:00.000Z"), decision: "blocked" },
    ]),
  ).toEqual([
    finding("a", 2, "2026-11-30T10:00:00.000Z"),
    { ...finding("a", 1, "2026-11-30T09:00:00.000Z"), decision: "blocked" },
  ]);
  expect(
    mergeDrift([
      drift("/a", 1, "2026-11-30T10:00:00.000Z"),
      drift("/b", 1, "2026-11-30T10:00:00.000Z"),
    ]),
  ).toHaveLength(2);
});
