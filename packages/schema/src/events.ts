/**
 * Events: immutable records (protocol §6).
 */
import * as v from "valibot";
import { AuthoritySchema, OriginSchema, type AuthorityScope, type EventType } from "./enums.ts";
import { hashCanonical, HashSchema, type Hash } from "./hash.ts";
import { PersonSubjectSchema, PurposeIdSchema, SubjectSchema, subjectKind } from "./identifiers.ts";
import { LocaleSchema, RegionSchema } from "./locale.ts";
import { DocumentSchema } from "./policy-version.ts";
import { TimestampSchema } from "./time.ts";
import { PROTOCOL_VERSION } from "./version.ts";

/** Purpose-level event types: they name a `purpose` and decide the grant (protocol §6, State). */
export const GRANT_EVENT_TYPES = ["granted", "withdrawn", "objected"] as const;
/** Document-level event types: they name a `document` instead of a purpose (protocol §6). */
export const DOCUMENT_EVENT_TYPES = ["notice_shown", "accepted"] as const;
/** Request event types: they name a data-subject `request` (protocol §10). */
export const REQUEST_EVENT_TYPES = [
  "request_export",
  "request_erasure",
  "request_completed",
] as const;

/** Valibot schema for the ID of a data-subject request: 1 to 64 of `A-Z a-z 0-9 _ -`. */
export const RequestIdSchema = v.pipe(
  v.string(),
  v.regex(/^[A-Za-z0-9_-]{1,64}$/, "Expected a request ID"),
);

/** Valibot schema for an event's `context`. Only locale and region; nothing about the client. */
export const EventContextSchema = v.strictObject({
  locale: v.exactOptional(LocaleSchema),
  region: v.exactOptional(RegionSchema),
});

const revision = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

const common = {
  v: v.literal(PROTOCOL_VERSION),
  subject: SubjectSchema,
  actor: v.exactOptional(PersonSubjectSchema),
  authority: v.exactOptional(AuthoritySchema),
  occurredAt: TimestampSchema,
  origin: OriginSchema,
  context: v.exactOptional(EventContextSchema),
};

const grantLevel = {
  ...common,
  purpose: PurposeIdSchema,
  revision,
  section: v.exactOptional(HashSchema),
  policy: v.exactOptional(HashSchema),
};

const members = {
  notice_shown: { ...common, document: DocumentSchema, policy: HashSchema },
  accepted: { ...common, document: DocumentSchema, policy: HashSchema, revision },
  granted: grantLevel,
  withdrawn: grantLevel,
  objected: grantLevel,
  request_export: { ...common, request: RequestIdSchema, deadline: TimestampSchema },
  request_erasure: {
    ...common,
    request: RequestIdSchema,
    deadline: TimestampSchema,
    purpose: v.exactOptional(PurposeIdSchema),
  },
  request_completed: { ...common, request: RequestIdSchema },
};

function actorRules(event: {
  subject: string;
  actor?: string | undefined;
  authority?: unknown;
}): boolean {
  if (subjectKind(event.subject) === "device" && event.actor !== undefined) return false;
  return (event.actor === undefined) === (event.authority === undefined);
}
const ACTOR_RULES_MESSAGE =
  "A device subject has no actor, and actor and authority appear only together";

const id = { id: HashSchema };

/**
 * Valibot schema for an event as it is hashed, without `id` (protocol §6).
 *
 * The check is strict: each type has a fixed set of members and unknown members are rejected, so
 * an event cannot carry an IP address, a user agent or free text. Every string member is an
 * identifier, a hash, a timestamp, a locale or region tag, or one of a closed list.
 *
 * - `granted`, `withdrawn`, `objected` name a `purpose` and its `revision`, and optionally the
 *   `section` and `policy` the subject saw.
 * - `notice_shown` and `accepted` name a `document` and the `policy` version instead of a
 *   purpose; `accepted` also names the document `revision`.
 * - `request_export`, `request_erasure` name a `request` and its `deadline`; `request_erasure`
 *   optionally one `purpose`. `request_completed` names the `request`.
 * - `actor` is absent for device subjects; `actor` and `authority` appear only together.
 */
export const EventSchema = v.pipe(
  v.variant("type", [
    v.strictObject({ type: v.literal("notice_shown"), ...members.notice_shown }),
    v.strictObject({ type: v.literal("accepted"), ...members.accepted }),
    v.strictObject({ type: v.literal("granted"), ...members.granted }),
    v.strictObject({ type: v.literal("withdrawn"), ...members.withdrawn }),
    v.strictObject({ type: v.literal("objected"), ...members.objected }),
    v.strictObject({ type: v.literal("request_export"), ...members.request_export }),
    v.strictObject({ type: v.literal("request_erasure"), ...members.request_erasure }),
    v.strictObject({ type: v.literal("request_completed"), ...members.request_completed }),
  ]),
  v.check((event) => actorRules(event), ACTOR_RULES_MESSAGE),
);

/** Valibot schema for an event together with its `id`, as stored and as exchanged in sync. */
export const StoredEventSchema = v.pipe(
  v.variant("type", [
    v.strictObject({ type: v.literal("notice_shown"), ...id, ...members.notice_shown }),
    v.strictObject({ type: v.literal("accepted"), ...id, ...members.accepted }),
    v.strictObject({ type: v.literal("granted"), ...id, ...members.granted }),
    v.strictObject({ type: v.literal("withdrawn"), ...id, ...members.withdrawn }),
    v.strictObject({ type: v.literal("objected"), ...id, ...members.objected }),
    v.strictObject({ type: v.literal("request_export"), ...id, ...members.request_export }),
    v.strictObject({ type: v.literal("request_erasure"), ...id, ...members.request_erasure }),
    v.strictObject({ type: v.literal("request_completed"), ...id, ...members.request_completed }),
  ]),
  v.check((event) => actorRules(event), ACTOR_RULES_MESSAGE),
);

/** An event as it is hashed, without `id` (glossary: Event; protocol §6). */
export type EventRecord = v.InferOutput<typeof EventSchema>;
/** An event before parsing, with plain strings for hashes. */
export type EventInput = v.InferInput<typeof EventSchema>;
/** An event together with its `id`. */
export type StoredEvent = v.InferOutput<typeof StoredEventSchema>;
/** A purpose-level event: `granted`, `withdrawn` or `objected`. */
export type GrantEvent = Extract<EventRecord, { type: (typeof GRANT_EVENT_TYPES)[number] }>;
/** A document-level event: `notice_shown` or `accepted`. */
export type DocumentEvent = Extract<EventRecord, { type: (typeof DOCUMENT_EVENT_TYPES)[number] }>;
/** A request event: `request_export`, `request_erasure` or `request_completed`. */
export type RequestEvent = Extract<EventRecord, { type: (typeof REQUEST_EVENT_TYPES)[number] }>;

/** True for `granted`, `withdrawn` and `objected` events. */
export function isGrantEvent<E extends { type: EventType }>(
  event: E,
): event is Extract<E, { type: (typeof GRANT_EVENT_TYPES)[number] }> {
  return (GRANT_EVENT_TYPES as readonly string[]).includes(event.type);
}

/** True for `notice_shown` and `accepted` events. */
export function isDocumentEvent<E extends { type: EventType }>(
  event: E,
): event is Extract<E, { type: (typeof DOCUMENT_EVENT_TYPES)[number] }> {
  return (DOCUMENT_EVENT_TYPES as readonly string[]).includes(event.type);
}

/** True for `request_export`, `request_erasure` and `request_completed` events. */
export function isRequestEvent<E extends { type: EventType }>(
  event: E,
): event is Extract<E, { type: (typeof REQUEST_EVENT_TYPES)[number] }> {
  return (REQUEST_EVENT_TYPES as readonly string[]).includes(event.type);
}

/** A problem found by {@link parseEvent}. */
export interface EventIssue {
  /** Dotted path of the offending member, e.g. `context.ip`. Empty for the event as a whole. */
  path: string;
  message: string;
}

/** The result of {@link parseEvent}. */
export type EventParseResult =
  | { ok: true; event: EventRecord }
  | { ok: false; issues: EventIssue[] };

/**
 * Strictly checks an event without `id` (protocol §6). Fails on unknown versions, unknown types,
 * missing or malformed members, and on any member the type does not define.
 */
export function parseEvent(input: unknown): EventParseResult {
  const result = v.safeParse(EventSchema, input);
  if (result.success) return { ok: true, event: result.output };
  return {
    ok: false,
    issues: result.issues.map((issue) => ({
      path: v.getDotPath(issue) ?? "",
      message: issue.message,
    })),
  };
}

/**
 * The ID of an event: the hash of its canonical content (protocol §6). An `id` member, if
 * present, is not part of the hashed content.
 */
export async function eventId(event: EventRecord | EventInput | StoredEvent): Promise<Hash> {
  const { id: _id, ...content } = event as EventRecord & { id?: unknown };
  return hashCanonical(content);
}

/** Returns the event with its `id` computed (protocol §6). */
export async function withEventId(event: EventRecord): Promise<StoredEvent> {
  return { ...event, id: await eventId(event) } as StoredEvent;
}

/** True when a stored event's `id` is the hash of its content. */
export async function verifyEventId(event: StoredEvent): Promise<boolean> {
  return (await eventId(event)) === event.id;
}

/**
 * The authority scope an actor needs to record each event type; `null` where none is needed.
 * The protocol names the scopes (glossary: Authority) but not this mapping; see the README.
 */
export const REQUIRED_AUTHORITY: Readonly<Record<EventType, AuthorityScope | null>> = {
  notice_shown: null,
  accepted: "terms.accept",
  granted: "consent.manage",
  withdrawn: "consent.manage",
  objected: "privacy.manage",
  request_export: "data.request",
  request_erasure: "data.request",
  request_completed: null,
};

/**
 * True when the event's `authority` covers what its type needs ({@link REQUIRED_AUTHORITY}).
 * Events without an actor (device subjects, events recorded by core) need none.
 */
export function hasRequiredAuthority(event: {
  type: EventType;
  actor?: string | undefined;
  authority?: readonly AuthorityScope[] | undefined;
}): boolean {
  const required = REQUIRED_AUTHORITY[event.type];
  if (required === null || event.actor === undefined) return true;
  return event.authority?.includes(required) ?? false;
}
