/**
 * Events: immutable records (protocol §7).
 */
import * as v from "valibot";
import { AuthoritySchema, OriginSchema, type AuthorityScope, type EventType } from "./enums.ts";
import { hashCanonical, HashSchema, type Hash } from "./hash.ts";
import {
  DeviceSubjectSchema,
  PersonSubjectSchema,
  PurposeIdSchema,
  SubjectSchema,
  subjectKind,
} from "./identifiers.ts";
import { LocaleSchema, RegionSchema } from "./locale.ts";
import { TimestampSchema } from "./time.ts";
import { PROTOCOL_VERSION } from "./version.ts";

/** Declaration-level event types: they name a `purpose` and decide the grant (protocol §7). */
export const GRANT_EVENT_TYPES = ["granted", "withdrawn"] as const;
/**
 * The event types that make a new consent version of a party (protocol §7, "Consent version"):
 * every consent, every withdrawal and every identity merge.
 */
export const CONSENT_EVENT_TYPES = ["granted", "withdrawn", "merged"] as const;
/** Request event types: they name a data-subject `request` (protocol §11). */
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
/** The number of a policy version of the app (protocol §7). */
const version = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

const common = {
  v: v.literal(PROTOCOL_VERSION),
  subject: SubjectSchema,
  actor: v.exactOptional(PersonSubjectSchema),
  authority: v.exactOptional(AuthoritySchema),
  occurredAt: TimestampSchema,
  origin: OriginSchema,
  context: v.exactOptional(EventContextSchema),
};

const members = {
  notice_shown: { ...common, version, policy: HashSchema },
  granted: {
    ...common,
    purpose: PurposeIdSchema,
    revision,
    version,
    policy: HashSchema,
    section: HashSchema,
  },
  withdrawn: {
    ...common,
    purpose: PurposeIdSchema,
    revision,
    version: v.exactOptional(version),
    policy: v.exactOptional(HashSchema),
    section: v.exactOptional(HashSchema),
  },
  merged: { ...common, from: DeviceSubjectSchema },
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

function mergeRules(event: { type: string; subject: string }): boolean {
  return event.type !== "merged" || subjectKind(event.subject) === "person";
}
const MERGE_RULES_MESSAGE = "An identity merge is recorded for a person subject";

const id = { id: HashSchema };

/**
 * Valibot schema for an event as it is hashed, without `id` (protocol §7).
 *
 * The check is strict: each type has a fixed set of members and unknown members are rejected, so
 * an event cannot carry an IP address, a user agent or free text. Every string member is an
 * identifier, a hash, a timestamp, a locale or region tag, or one of a closed list.
 *
 * - `granted` names one declaration (`purpose`) and its `revision`, the policy version the party
 *   saw (`version`, its root hash `policy`) and the hash of the declaration's text block
 *   (`section`). One act that allows several declarations is one event per declaration.
 * - `withdrawn` names the declaration and its revision; the three references are optional.
 * - `notice_shown` names the policy version shown.
 * - `merged` links an anonymous visitor (`from`, a device) to the account in `subject`.
 * - `request_export`, `request_erasure` name a `request` and its `deadline`; `request_erasure`
 *   optionally one `purpose`. `request_completed` names the `request`.
 * - `actor` is absent for device subjects; `actor` and `authority` appear only together.
 */
export const EventSchema = v.pipe(
  v.variant("type", [
    v.strictObject({ type: v.literal("notice_shown"), ...members.notice_shown }),
    v.strictObject({ type: v.literal("granted"), ...members.granted }),
    v.strictObject({ type: v.literal("withdrawn"), ...members.withdrawn }),
    v.strictObject({ type: v.literal("merged"), ...members.merged }),
    v.strictObject({ type: v.literal("request_export"), ...members.request_export }),
    v.strictObject({ type: v.literal("request_erasure"), ...members.request_erasure }),
    v.strictObject({ type: v.literal("request_completed"), ...members.request_completed }),
  ]),
  v.check((event) => actorRules(event), ACTOR_RULES_MESSAGE),
  v.check((event) => mergeRules(event), MERGE_RULES_MESSAGE),
);

/** Valibot schema for an event together with its `id`, as stored and as exchanged in sync. */
export const StoredEventSchema = v.pipe(
  v.variant("type", [
    v.strictObject({ type: v.literal("notice_shown"), ...id, ...members.notice_shown }),
    v.strictObject({ type: v.literal("granted"), ...id, ...members.granted }),
    v.strictObject({ type: v.literal("withdrawn"), ...id, ...members.withdrawn }),
    v.strictObject({ type: v.literal("merged"), ...id, ...members.merged }),
    v.strictObject({ type: v.literal("request_export"), ...id, ...members.request_export }),
    v.strictObject({ type: v.literal("request_erasure"), ...id, ...members.request_erasure }),
    v.strictObject({ type: v.literal("request_completed"), ...id, ...members.request_completed }),
  ]),
  v.check((event) => actorRules(event), ACTOR_RULES_MESSAGE),
  v.check((event) => mergeRules(event), MERGE_RULES_MESSAGE),
);

/** An event as it is hashed, without `id` (glossary: Event; protocol §7). */
export type EventRecord = v.InferOutput<typeof EventSchema>;
/** An event before parsing, with plain strings for hashes. */
export type EventInput = v.InferInput<typeof EventSchema>;
/** An event together with its `id`. */
export type StoredEvent = v.InferOutput<typeof StoredEventSchema>;
/** A declaration-level event: `granted` or `withdrawn`. */
export type GrantEvent = Extract<EventRecord, { type: (typeof GRANT_EVENT_TYPES)[number] }>;
/** A request event: `request_export`, `request_erasure` or `request_completed`. */
export type RequestEvent = Extract<EventRecord, { type: (typeof REQUEST_EVENT_TYPES)[number] }>;

/** True for `granted` and `withdrawn` events. */
export function isGrantEvent<E extends { type: EventType }>(
  event: E,
): event is Extract<E, { type: (typeof GRANT_EVENT_TYPES)[number] }> {
  return (GRANT_EVENT_TYPES as readonly string[]).includes(event.type);
}

/** True for the events that make a new consent version: `granted`, `withdrawn`, `merged`. */
export function isConsentEvent<E extends { type: EventType }>(
  event: E,
): event is Extract<E, { type: (typeof CONSENT_EVENT_TYPES)[number] }> {
  return (CONSENT_EVENT_TYPES as readonly string[]).includes(event.type);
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
 * Strictly checks an event without `id` (protocol §7). Fails on unknown versions, unknown types,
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
 * The ID of an event: the hash of its canonical content (protocol §7). An `id` member, if
 * present, is not part of the hashed content.
 */
export async function eventId(event: EventRecord | EventInput | StoredEvent): Promise<Hash> {
  const { id: _id, ...content } = event as EventRecord & { id?: unknown };
  return hashCanonical(content);
}

/** Returns the event with its `id` computed (protocol §7). */
export async function withEventId(event: EventRecord): Promise<StoredEvent> {
  return { ...event, id: await eventId(event) } as StoredEvent;
}

/** True when a stored event's `id` is the hash of its content. */
export async function verifyEventId(event: StoredEvent): Promise<boolean> {
  return (await eventId(event)) === event.id;
}

/**
 * The authority scope an actor needs to record each event type; `null` where none is needed.
 * The scopes are in the glossary (Authority); this mapping is in protocol §7.
 */
export const REQUIRED_AUTHORITY: Readonly<Record<EventType, AuthorityScope | null>> = {
  notice_shown: null,
  granted: "consent.manage",
  withdrawn: "consent.manage",
  merged: "consent.manage",
  request_export: "data.request",
  request_erasure: "data.request",
  request_completed: null,
};

/**
 * True when the event's `authority` covers what its type needs ({@link REQUIRED_AUTHORITY}).
 * Events without an actor (anonymous visitors, events recorded by core) need none.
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
