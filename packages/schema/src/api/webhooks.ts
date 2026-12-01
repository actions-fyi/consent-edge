/**
 * Bodies of the webhooks core sends to the app (protocol §11, "Webhooks from core to the app").
 * Each is a signed `POST` to the app's webhook route (`signRequest`).
 */
import * as v from "valibot";
import { RequestIdSchema } from "../events.ts";
import { HashSchema } from "../hash.ts";
import { HoldingRefSchema, HoldingTargetSchema } from "../holdings.ts";
import { AppSlugSchema, DeclarationIdSchema, SubjectSchema } from "../identifiers.ts";
import { PolicyVersionNumberSchema } from "../policy-version.ts";
import { TimestampSchema } from "../time.ts";
import { TierSchema } from "../enums.ts";
import { PROTOCOL_VERSION } from "../version.ts";
import { REQUEST_KINDS } from "./app.ts";

/** The webhook event names (protocol §11). */
export const WEBHOOK_TYPES = [
  "sync.poke",
  "policy.in_force",
  "request.created",
  "deletion_task.done",
] as const;
/** One of {@link WEBHOOK_TYPES}. */
export type WebhookType = (typeof WEBHOOK_TYPES)[number];

const envelope = {
  v: v.literal(PROTOCOL_VERSION),
  /** Unique per delivery attempt series; the app ignores an ID it has handled. */
  id: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  sentAt: TimestampSchema,
};

/** Valibot schema for `sync.poke`: subjects whose events changed. The app syncs. */
export const SyncPokeWebhookSchema = v.object({
  ...envelope,
  type: v.literal("sync.poke"),
  subjects: v.array(SubjectSchema),
});
/** Body of the `sync.poke` webhook. */
export type SyncPokeWebhook = v.InferOutput<typeof SyncPokeWebhookSchema>;

/** Valibot schema for `policy.in_force`: a policy version of the app has come into force. */
export const PolicyInForceWebhookSchema = v.object({
  ...envelope,
  type: v.literal("policy.in_force"),
  app: AppSlugSchema,
  /** The number of the version and its root hash. */
  number: PolicyVersionNumberSchema,
  root: HashSchema,
  effectiveAt: TimestampSchema,
  /** Tier of the change that created the version (protocol §5). */
  tier: TierSchema,
});
/** Body of the `policy.in_force` webhook. */
export type PolicyInForceWebhook = v.InferOutput<typeof PolicyInForceWebhookSchema>;

/** Valibot schema for `request.created`: a user filed a request in the user dashboard. */
export const RequestCreatedWebhookSchema = v.object({
  ...envelope,
  type: v.literal("request.created"),
  request: RequestIdSchema,
  kind: v.picklist(REQUEST_KINDS),
  subject: SubjectSchema,
  declaration: v.exactOptional(DeclarationIdSchema),
  deadline: TimestampSchema,
});
/** Body of the `request.created` webhook. */
export type RequestCreatedWebhook = v.InferOutput<typeof RequestCreatedWebhookSchema>;

/**
 * Valibot schema for `deletion_task.done`: the privacy contact marked a deletion task done. The
 * app drops the holding the task was made from (protocol §7, "Holdings and deletion").
 */
export const DeletionTaskDoneWebhookSchema = v.object({
  ...envelope,
  type: v.literal("deletion_task.done"),
  /** The ID of the task (`deletionTaskId`). */
  task: HashSchema,
  subject: SubjectSchema,
  declaration: DeclarationIdSchema,
  target: HoldingTargetSchema,
  ref: HoldingRefSchema,
  doneAt: TimestampSchema,
});
/** Body of the `deletion_task.done` webhook. */
export type DeletionTaskDoneWebhook = v.InferOutput<typeof DeletionTaskDoneWebhookSchema>;

/** Valibot schema for any webhook body, discriminated by `type`. */
export const WebhookSchema = v.variant("type", [
  SyncPokeWebhookSchema,
  PolicyInForceWebhookSchema,
  RequestCreatedWebhookSchema,
  DeletionTaskDoneWebhookSchema,
]);
/** Any webhook body. */
export type Webhook = v.InferOutput<typeof WebhookSchema>;
