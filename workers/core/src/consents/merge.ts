/**
 * Identity merge (protocol §7, "Identity merge"; §11, `POST /v1/apps/{app}/merges`): an anonymous
 * visitor signs in. The merge is its own record; nothing earlier is rewritten.
 */
import { EventSchema, eventId, mergeConsent, mergeRecord, toTimestamp } from "@consentedge/schema";
import type { MergeRequest, MergeResponse, StoredEvent } from "@consentedge/schema";
import * as v from "valibot";
import { HttpProblem } from "../http/problem.ts";
import type { AppRecord } from "../store/index.ts";
import {
  checkConsentRecord,
  pokeApp,
  storeConsent,
  verifyEvidence,
  type ConsentContext,
  type ConsentSubmission,
  type ReceiptCheck,
} from "./record.ts";
import { expiryOf, partyState } from "./state.ts";

function refused(code: string, detail: string): HttpProblem {
  return new HttpProblem("invalid_event", { detail, extensions: { code } });
}

/**
 * Merges an anonymous visitor into an account, or says what to ask first.
 *
 * - A pair that was merged before answers `merged` again, with the records core holds for it.
 * - Without conflicts core records one `merged` event for the account (`mergeRecord`).
 * - With conflicts and no `answer` nothing is recorded: the response lists the conflicts.
 * - With conflicts and an `answer`, the answer must be a consent for the account and the
 *   version in force that offers exactly the conflicting declarations, not dated before the
 *   merge, with a proof and a receipt that verify. Core then records the merge and the answer.
 *
 * Answers `conflict` (409) while no policy version is in force: there is nothing to merge
 * against. An `answer` for a merge without conflicts is refused (`nothing_to_answer`).
 */
export async function mergeIdentities(
  context: ConsentContext,
  app: AppRecord,
  request: MergeRequest,
  check: ReceiptCheck,
): Promise<MergeResponse> {
  const { store } = context;
  const { anonymous, account } = request;
  const accountSide = await partyState(store, app, account, context.now);
  const merged = accountSide.events.find(
    (event) => event.type === "merged" && event.from === anonymous,
  );
  if (merged) {
    const answerId = request.answer ? await eventId(request.answer.event) : undefined;
    const answer = accountSide.events.find((event) => event.id === answerId);
    return {
      status: "merged",
      events: answer ? [merged, answer] : [merged],
      state: accountSide.state,
    };
  }
  const { inForce } = accountSide;
  if (!inForce) {
    throw new HttpProblem("conflict", {
      detail: "The app has no policy version in force.",
      extensions: { code: "no_policy_in_force" },
    });
  }
  const anonymousEvents = await store.subjectEvents(app.id, anonymous);
  const result = mergeConsent(anonymousEvents, accountSide.events, inForce.version, {
    expiry: expiryOf(app, context.now),
  });
  if (result.status === "conflict" && !request.answer) {
    return {
      status: "conflict",
      conflicts: result.conflicts,
      carry: result.carry.map((grant) => grant.declaration).toSorted(),
    };
  }
  if (result.status === "merged" && request.answer) {
    throw refused("nothing_to_answer", "The merge has no conflicts to answer.");
  }
  let answer: ConsentSubmission | undefined;
  if (request.answer) {
    const { event, proof, receipt } = request.answer;
    if (event.type !== "consent") throw refused("answer_mismatch", "Expected a consent record.");
    answer = { event, proof, receipt };
    const asked = result.status === "conflict" ? result.conflicts : [];
    const offered = Object.keys(event.offered).toSorted();
    if (
      event.subject !== account ||
      event.version !== inForce.version.number ||
      offered.length !== asked.length ||
      asked.some((conflict) => !offered.includes(conflict.declaration))
    ) {
      throw refused(
        "answer_mismatch",
        "The answer must be a consent of the account for the version in force that offers exactly the conflicting declarations.",
      );
    }
    if (event.occurredAt < request.occurredAt) {
      throw refused("answer_before_merge", "The answer is dated before the merge.");
    }
    await checkConsentRecord(context, app, event, check.origin);
    await verifyEvidence(answer, check);
  }
  const record = v.parse(
    EventSchema,
    mergeRecord({ account, anonymous, result, occurredAt: request.occurredAt, origin: "gate" }),
  );
  const mergedEvent = { ...record, id: await eventId(record) } as StoredEvent;
  await store.appendEvents(app.id, [mergedEvent], { receivedAt: toTimestamp(context.now) });
  const events = [mergedEvent];
  if (answer) events.push((await storeConsent(context, app, answer)).event);
  await pokeApp(context, app.id, [account]);
  const { state } = await partyState(store, app, account, context.now);
  return { status: "merged", events, state };
}
