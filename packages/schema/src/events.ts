/**
 * Events: immutable records (protocol §7).
 */
import * as v from "valibot";
import { AuthoritySchema, OriginSchema, type AuthorityScope, type EventType } from "./enums.ts";
import { hashCanonical, HashSchema, type Hash } from "./hash.ts";
import {
  AppSlugSchema,
  DeclarationIdListSchema,
  DeclarationIdSchema,
  DeviceSubjectSchema,
  PersonSubjectSchema,
  subjectApp,
  SubjectSchema,
  subjectKind,
} from "./identifiers.ts";
import { LocaleSchema, RegionSchema } from "./locale.ts";
import { TimestampSchema } from "./time.ts";
import { PROTOCOL_VERSION } from "./version.ts";

/**
 * The event types that make a new consent version of a party (protocol §7, "Consent version"):
 * every consent, every withdrawal and every identity merge.
 */
export const CONSENT_EVENT_TYPES = ["consent", "withdrawn", "merged"] as const;
/** Request event types: they name a data-subject `request` (protocol §11). */
export const REQUEST_EVENT_TYPES = [
  "request_export",
  "request_erasure",
  "request_completed",
] as const;

/** Most declarations one event names. */
export const MAX_DECLARATIONS_PER_EVENT = 256;

/** Valibot schema for the ID of a data-subject request: 1 to 64 of `A-Z a-z 0-9 _ -`. */
export const RequestIdSchema = v.pipe(
  v.string(),
  v.regex(/^[A-Za-z0-9_-]{1,64}$/, "Expected a request ID"),
);

/**
 * Valibot schema for an event's `context`: the locale the party was served, the place it was
 * resolved to (a country such as `DE` or a region such as `US-CA`), and whether the request
 * carried the Global Privacy Control signal. Nothing else about the client.
 */
export const EventContextSchema = v.strictObject({
  locale: v.exactOptional(LocaleSchema),
  region: v.exactOptional(RegionSchema),
  gpc: v.exactOptional(v.boolean()),
});

const revision = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
/** The number of a policy version of the app (protocol §6). */
const version = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

function limited<S extends v.GenericSchema<Record<string, unknown>>>(schema: S) {
  return v.pipe(
    schema,
    v.check(
      (value) => Object.keys(value).length <= MAX_DECLARATIONS_PER_EVENT,
      `At most ${MAX_DECLARATIONS_PER_EVENT} declarations`,
    ),
  );
}

/** Valibot schema for what a consent record keeps of an optional declaration it offered. */
export const OfferedBlockSchema = v.strictObject({
  /** The declaration's revision in the policy version. */
  revision,
  /** The hash of the declaration's text block. */
  block: HashSchema,
});

/** Valibot schema for a grant an identity merge carries from the anonymous visitor. */
export const CarriedGrantSchema = v.strictObject({
  revision,
  /** The policy version the visitor consented to, and its root hash. */
  version,
  policy: HashSchema,
  /** The hash of the declaration's text block in that version. */
  block: HashSchema,
  /** The ID of the visitor's consent record. Its proof stays the proof of this grant. */
  consent: HashSchema,
  /** When the visitor gave the consent. The validity counts from here. */
  givenAt: TimestampSchema,
});

/**
 * Valibot schema for what an identity merge says of the visitor's answer (protocol §7): the
 * policy version the visitor answered last and what that answer covered.
 */
export const MergedAnswerSchema = v.pipe(
  v.strictObject({
    /** The policy version the visitor answered last, and its root hash. */
    version,
    policy: HashSchema,
    /** When the visitor answered it last. */
    at: TimestampSchema,
    /** Every declaration the visitor was presented with for that version, sorted. */
    presented: v.pipe(DeclarationIdListSchema, v.maxLength(MAX_DECLARATIONS_PER_EVENT)),
    /**
     * The declarations the visitor declined that the account takes over as declined, sorted:
     * those the account has no standing answer for.
     */
    declined: v.pipe(DeclarationIdListSchema, v.maxLength(MAX_DECLARATIONS_PER_EVENT)),
  }),
  v.check(
    (answer) => answer.declined.every((id) => answer.presented.includes(id)),
    "A declined declaration was presented",
  ),
);

const common = {
  v: v.literal(PROTOCOL_VERSION),
  app: AppSlugSchema,
  subject: SubjectSchema,
  actor: v.exactOptional(PersonSubjectSchema),
  authority: v.exactOptional(AuthoritySchema),
  occurredAt: TimestampSchema,
  origin: OriginSchema,
  context: v.exactOptional(EventContextSchema),
};

const members = {
  consent: {
    ...common,
    version,
    policy: HashSchema,
    offered: limited(v.record(DeclarationIdSchema, OfferedBlockSchema)),
    granted: DeclarationIdListSchema,
    presented: v.pipe(DeclarationIdListSchema, v.maxLength(MAX_DECLARATIONS_PER_EVENT)),
    proof: HashSchema,
  },
  withdrawn: {
    ...common,
    declarations: v.pipe(
      DeclarationIdListSchema,
      v.minLength(1),
      v.maxLength(MAX_DECLARATIONS_PER_EVENT),
    ),
  },
  merged: {
    ...common,
    from: DeviceSubjectSchema,
    carried: limited(v.record(DeclarationIdSchema, CarriedGrantSchema)),
    answered: v.exactOptional(MergedAnswerSchema),
  },
  request_export: { ...common, request: RequestIdSchema, deadline: TimestampSchema },
  request_erasure: {
    ...common,
    request: RequestIdSchema,
    deadline: TimestampSchema,
    declaration: v.exactOptional(DeclarationIdSchema),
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

function appRules(event: { app: string; subject: string; actor?: string | undefined }): boolean {
  return [event.subject, event.actor].every((subject) => {
    const app = subject === undefined ? undefined : subjectApp(subject);
    return app === undefined || app === event.app;
  });
}
const APP_RULES_MESSAGE = "Subject and actor must belong to the event's app";

function typeRules(event: {
  type: string;
  subject: string;
  offered?: Record<string, unknown>;
  granted?: readonly string[];
  presented?: readonly string[];
  carried?: Record<string, unknown>;
  answered?: { declined: readonly string[] } | undefined;
}): boolean {
  if (event.type === "merged") {
    const carried = event.carried ?? {};
    return (
      subjectKind(event.subject) === "person" &&
      (event.answered?.declined ?? []).every((id) => !Object.hasOwn(carried, id))
    );
  }
  if (event.type !== "consent" || !event.offered) return true;
  const offered = event.offered;
  const presented = event.presented ?? [];
  return (
    presented.length > 0 &&
    Object.keys(offered).every((id) => presented.includes(id)) &&
    (event.granted ?? []).every((id) => Object.hasOwn(offered, id))
  );
}
const TYPE_RULES_MESSAGE =
  "A consent presents at least one declaration, presents what it offers and grants only offered ones; a merge is recorded for a person and does not decline what it carries";

const id = { id: HashSchema };

/**
 * Valibot schema for an event as it is hashed, without `id` (protocol §7).
 *
 * The check is strict: each type has a fixed set of members and unknown members are rejected, so
 * an event cannot carry an IP address, a user agent or free text. Every string member is an
 * identifier, a hash, a timestamp, a locale or region tag, or one of a closed list.
 *
 * - `consent` is one act on a consent page: the policy version the party saw (`version`, its
 *   root hash `policy`), every optional declaration the page offered with its revision and the
 *   hash of its text block (`offered`), the ones the party allowed (`granted`, sorted), every
 *   declaration the page presented, required ones included (`presented`, sorted, at least one,
 *   and every offered one), and the hash of the proof of consent (`proof`). An offered
 *   declaration that is not granted is declined. A page that presents only required
 *   declarations offers none.
 * - `withdrawn` names the declarations withdrawn (sorted).
 * - `merged` links an anonymous visitor (`from`, a device) to the account in `subject`, names
 *   the grants carried over (`carried`) and, when the visitor answered a policy version, that
 *   answer (`answered`). A declaration is not both carried and declined.
 * - `request_export`, `request_erasure` name a `request` and its `deadline`; `request_erasure`
 *   optionally one `declaration`. `request_completed` names the `request`.
 * - `actor` is absent for device subjects; `actor` and `authority` appear only together.
 * - Person and organisation IDs in `subject` and `actor` belong to `app`.
 */
export const EventSchema = v.pipe(
  v.variant("type", [
    v.strictObject({ type: v.literal("consent"), ...members.consent }),
    v.strictObject({ type: v.literal("withdrawn"), ...members.withdrawn }),
    v.strictObject({ type: v.literal("merged"), ...members.merged }),
    v.strictObject({ type: v.literal("request_export"), ...members.request_export }),
    v.strictObject({ type: v.literal("request_erasure"), ...members.request_erasure }),
    v.strictObject({ type: v.literal("request_completed"), ...members.request_completed }),
  ]),
  v.check((event) => actorRules(event), ACTOR_RULES_MESSAGE),
  v.check((event) => appRules(event), APP_RULES_MESSAGE),
  v.check((event) => typeRules(event), TYPE_RULES_MESSAGE),
);

/** Valibot schema for an event together with its `id`, as stored and as exchanged in sync. */
export const StoredEventSchema = v.pipe(
  v.variant("type", [
    v.strictObject({ type: v.literal("consent"), ...id, ...members.consent }),
    v.strictObject({ type: v.literal("withdrawn"), ...id, ...members.withdrawn }),
    v.strictObject({ type: v.literal("merged"), ...id, ...members.merged }),
    v.strictObject({ type: v.literal("request_export"), ...id, ...members.request_export }),
    v.strictObject({ type: v.literal("request_erasure"), ...id, ...members.request_erasure }),
    v.strictObject({ type: v.literal("request_completed"), ...id, ...members.request_completed }),
  ]),
  v.check((event) => actorRules(event), ACTOR_RULES_MESSAGE),
  v.check((event) => appRules(event), APP_RULES_MESSAGE),
  v.check((event) => typeRules(event), TYPE_RULES_MESSAGE),
);

/** An event as it is hashed, without `id` (glossary: Event; protocol §7). */
export type EventRecord = v.InferOutput<typeof EventSchema>;
/** An event before parsing, with plain strings for hashes. */
export type EventInput = v.InferInput<typeof EventSchema>;
/** An event together with its `id`. */
export type StoredEvent = v.InferOutput<typeof StoredEventSchema>;
/** A consent record. */
export type ConsentEvent = Extract<EventRecord, { type: "consent" }>;
/** A consent record before parsing. */
export type ConsentEventInput = Extract<EventInput, { type: "consent" }>;
/** A request event: `request_export`, `request_erasure` or `request_completed`. */
export type RequestEvent = Extract<EventRecord, { type: (typeof REQUEST_EVENT_TYPES)[number] }>;

/** True for the events that make a new consent version: `consent`, `withdrawn`, `merged`. */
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
  consent: "consent.manage",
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
