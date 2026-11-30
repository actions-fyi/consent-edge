/**
 * Bodies of the webhooks core sends to the app (protocol §11, "Webhooks from core to the app").
 * Each is a signed `POST` to the app's webhook route (`signRequest`).
 */
import * as v from "valibot";
import { RequestIdSchema } from "../events.ts";
import { HashSchema } from "../hash.ts";
import { PurposeIdSchema, SubjectSchema } from "../identifiers.ts";
import { LocaleSchema, RegionSchema } from "../locale.ts";
import { DocumentSchema } from "../policy-version.ts";
import { TimestampSchema } from "../time.ts";
import { TierSchema } from "../enums.ts";
import { PROTOCOL_VERSION } from "../version.ts";
import { REQUEST_KINDS } from "./app.ts";

/** The webhook event names (protocol §11). */
export const WEBHOOK_TYPES = ["sync.poke", "policy.published", "request.created"] as const;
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

/** Valibot schema for `policy.published`: a new version is in force. */
export const PolicyPublishedWebhookSchema = v.object({
  ...envelope,
  type: v.literal("policy.published"),
  policy: HashSchema,
  document: DocumentSchema,
  locale: LocaleSchema,
  region: RegionSchema,
  revision: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  manifest: HashSchema,
  effectiveAt: TimestampSchema,
  /** Tier of the change that created the version (protocol §5). */
  tier: TierSchema,
  /** From when on a subject must have seen a version of the document; see the policy list. */
  noticeFrom: TimestampSchema,
});
/** Body of the `policy.published` webhook. */
export type PolicyPublishedWebhook = v.InferOutput<typeof PolicyPublishedWebhookSchema>;

/** Valibot schema for `request.created`: a user filed a request in the user dashboard. */
export const RequestCreatedWebhookSchema = v.object({
  ...envelope,
  type: v.literal("request.created"),
  request: RequestIdSchema,
  kind: v.picklist(REQUEST_KINDS),
  subject: SubjectSchema,
  purpose: v.exactOptional(PurposeIdSchema),
  deadline: TimestampSchema,
});
/** Body of the `request.created` webhook. */
export type RequestCreatedWebhook = v.InferOutput<typeof RequestCreatedWebhookSchema>;

/** Valibot schema for any webhook body, discriminated by `type`. */
export const WebhookSchema = v.variant("type", [
  SyncPokeWebhookSchema,
  PolicyPublishedWebhookSchema,
  RequestCreatedWebhookSchema,
]);
/** Any webhook body. */
export type Webhook = v.InferOutput<typeof WebhookSchema>;
