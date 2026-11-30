/**
 * Where an identity merge stands (protocol §7, "Identity merge"). Core decides a merge, because
 * only core holds both sides' records; the middleware asks after the response and keeps the
 * answer here until the browser's next request.
 */
import {
  ConsentStateSchema,
  DeclarationIdListSchema,
  MergeConflictSchema,
  type MergeRequest,
  type MergeResponse,
  type SubjectId,
} from "@consentedge/schema";
import * as v from "valibot";
import { cacheKey } from "./cache.ts";
import { storePartyState } from "./party.ts";
import type { Runtime } from "./runtime.ts";

const MergeStateSchema = v.variant("status", [
  /** Asked, not answered yet. */
  v.object({ status: v.literal("pending"), account: v.string(), at: v.number() }),
  /** Core recorded the merge. `state` is the account's state after it. */
  v.object({ status: v.literal("merged"), account: v.string(), state: ConsentStateSchema }),
  /** The user must be asked first. */
  v.object({
    status: v.literal("conflict"),
    account: v.string(),
    conflicts: v.array(MergeConflictSchema),
    carry: DeclarationIdListSchema,
  }),
  /** The user answered the prompt; the answer is on its way to core. */
  v.object({ status: v.literal("answered"), account: v.string() }),
]);
/** Where the merge of one visitor into one account stands. */
export type MergeState = v.InferOutput<typeof MergeStateSchema>;

/** How long a merge that got no answer from core is left alone before it is asked again. */
export const MERGE_PENDING_MS = 10 * 60 * 1000;

const DAY_SECONDS = 24 * 60 * 60;

function key(runtime: Runtime, anonymous: SubjectId): string {
  return cacheKey(runtime, `merge:${anonymous}`);
}

/** Reads where the merge of a visitor into an account stands; `undefined` if it was not begun. */
export async function readMergeState(
  runtime: Runtime,
  anonymous: SubjectId,
  account: SubjectId,
): Promise<MergeState | undefined> {
  const parsed = v.safeParse(
    MergeStateSchema,
    await runtime.env.CACHE.get(key(runtime, anonymous), "json"),
  );
  if (!parsed.success || parsed.output.account !== account) return undefined;
  const state = parsed.output;
  if (state.status === "pending" && runtime.now - state.at >= MERGE_PENDING_MS) return undefined;
  return state;
}

/** Writes where a merge stands. Conflicts wait for the user for 30 days. */
export async function writeMergeState(
  runtime: Runtime,
  anonymous: SubjectId,
  state: MergeState,
): Promise<void> {
  await runtime.env.CACHE.put(key(runtime, anonymous), JSON.stringify(state), {
    expirationTtl: state.status === "conflict" ? 30 * DAY_SECONDS : DAY_SECONDS,
  });
}

/** Keeps core's answer to a merge request for the browser's next request. */
export async function storeMergeOutcome(
  runtime: Runtime,
  request: MergeRequest,
  response: MergeResponse,
): Promise<void> {
  if (response.status === "merged") {
    await storePartyState(runtime, response.state);
    await writeMergeState(runtime, request.anonymous, {
      status: "merged",
      account: request.account,
      state: response.state,
    });
    return;
  }
  await writeMergeState(runtime, request.anonymous, {
    status: "conflict",
    account: request.account,
    conflicts: response.conflicts,
    carry: response.carry,
  });
}
