/**
 * The closed vocabularies of the glossary and the protocol.
 */
import * as v from "valibot";

/** Party kinds (glossary: Party). An anonymous visitor is a `device`. */
export const SUBJECT_KINDS = ["device", "person", "organisation"] as const;
/** One of {@link SUBJECT_KINDS}. */
export type SubjectKind = (typeof SUBJECT_KINDS)[number];

/** Data owners (glossary: Data owner; protocol §3). Data has exactly one owner. */
export const DATA_OWNERS = ["person", "organisation", "public"] as const;
/** One of {@link DATA_OWNERS}. */
export type DataOwner = (typeof DATA_OWNERS)[number];
/** Valibot schema for {@link DataOwner}. */
export const DataOwnerSchema = v.picklist(DATA_OWNERS);

/** Operations: what a declaration does with a data item (glossary: Operation). */
export const OPERATIONS = ["collect", "store", "use", "share"] as const;
/** One of {@link OPERATIONS}. */
export type Operation = (typeof OPERATIONS)[number];
/** Valibot schema for {@link Operation}. */
export const OperationSchema = v.picklist(OPERATIONS);

/** Tiers, from lightest to heaviest (glossary: Tier; protocol §5). */
export const TIERS = ["editorial", "additive", "breaking"] as const;
/** One of {@link TIERS}. */
export type Tier = (typeof TIERS)[number];
/** Valibot schema for {@link Tier}. */
export const TierSchema = v.picklist(TIERS);

/** Event types (glossary: Event; protocol §7). */
export const EVENT_TYPES = [
  "notice_shown",
  "granted",
  "withdrawn",
  "merged",
  "request_export",
  "request_erasure",
  "request_completed",
] as const;
/** One of {@link EVENT_TYPES}. */
export type EventType = (typeof EVENT_TYPES)[number];

/** Who recorded an event (protocol §7). */
export const ORIGINS = ["app", "core", "gate"] as const;
/** One of {@link ORIGINS}. */
export type Origin = (typeof ORIGINS)[number];
/** Valibot schema for {@link Origin}. */
export const OriginSchema = v.picklist(ORIGINS);

/** Authority scopes an actor can hold for a party (glossary: Authority; protocol §10). */
export const AUTHORITY_SCOPES = ["consent.manage", "data.request"] as const;
/** One of {@link AUTHORITY_SCOPES}. */
export type AuthorityScope = (typeof AUTHORITY_SCOPES)[number];
/** Valibot schema for {@link AuthorityScope}. */
export const AuthorityScopeSchema = v.picklist(AUTHORITY_SCOPES);

/** Valibot schema for a non-empty list of distinct authority scopes. */
export const AuthoritySchema = v.pipe(
  v.array(AuthorityScopeSchema),
  v.minLength(1),
  v.check((scopes) => new Set(scopes).size === scopes.length, "Authority scopes must be distinct"),
);

/** Where a policy version's content came from (protocol §6). */
export const POLICY_SOURCES = ["served", "authored"] as const;
/** One of {@link POLICY_SOURCES}. */
export type PolicySource = (typeof POLICY_SOURCES)[number];
/** Valibot schema for {@link PolicySource}. */
export const PolicySourceSchema = v.picklist(POLICY_SOURCES);

/** Lifecycle states of a policy version (protocol §6). */
export const POLICY_VERSION_STATES = [
  "pending",
  "approved",
  "in_force",
  "rejected",
  "superseded",
] as const;
/** One of {@link POLICY_VERSION_STATES}. */
export type PolicyVersionState = (typeof POLICY_VERSION_STATES)[number];
/** Valibot schema for {@link PolicyVersionState}. */
export const PolicyVersionStateSchema = v.picklist(POLICY_VERSION_STATES);
