/**
 * The closed vocabularies of the glossary and the protocol.
 */
import * as v from "valibot";

/** Subject kinds (glossary: Subject). */
export const SUBJECT_KINDS = ["device", "person", "organisation"] as const;
/** One of {@link SUBJECT_KINDS}. */
export type SubjectKind = (typeof SUBJECT_KINDS)[number];

/** Data classes (glossary: Data class). */
export const DATA_CLASSES = ["personal", "confidential", "public"] as const;
/** One of {@link DATA_CLASSES}. */
export type DataClass = (typeof DATA_CLASSES)[number];
/** Valibot schema for {@link DataClass}. */
export const DataClassSchema = v.picklist(DATA_CLASSES);

/** Data owners (glossary: Data owner). */
export const DATA_OWNERS = ["person", "organisation", "public"] as const;
/** One of {@link DATA_OWNERS}. */
export type DataOwner = (typeof DATA_OWNERS)[number];
/** Valibot schema for {@link DataOwner}. */
export const DataOwnerSchema = v.picklist(DATA_OWNERS);

/** Instruments: what permits a purpose (glossary: Instrument; protocol §8). */
export const INSTRUMENTS = [
  "consent",
  "contract",
  "legitimate_interest",
  "legal_obligation",
  "processor_agreement",
  "confidentiality_terms",
  "source_terms",
] as const;
/** One of {@link INSTRUMENTS}. */
export type Instrument = (typeof INSTRUMENTS)[number];
/** Valibot schema for {@link Instrument}. */
export const InstrumentSchema = v.picklist(INSTRUMENTS);

/** Operations: what a purpose does with a data item (glossary: Operation). */
export const OPERATIONS = ["collect", "store", "use", "share"] as const;
/** One of {@link OPERATIONS}. */
export type Operation = (typeof OPERATIONS)[number];
/** Valibot schema for {@link Operation}. */
export const OperationSchema = v.picklist(OPERATIONS);

/** Tiers, from lightest to heaviest (glossary: Tier; protocol §4). */
export const TIERS = ["editorial", "additive", "breaking"] as const;
/** One of {@link TIERS}. */
export type Tier = (typeof TIERS)[number];
/** Valibot schema for {@link Tier}. */
export const TierSchema = v.picklist(TIERS);

/** Event types (glossary: Event; protocol §6). */
export const EVENT_TYPES = [
  "notice_shown",
  "accepted",
  "granted",
  "withdrawn",
  "objected",
  "request_export",
  "request_erasure",
  "request_completed",
] as const;
/** One of {@link EVENT_TYPES}. */
export type EventType = (typeof EVENT_TYPES)[number];

/** Who recorded an event (protocol §6). */
export const ORIGINS = ["app", "core", "gate"] as const;
/** One of {@link ORIGINS}. */
export type Origin = (typeof ORIGINS)[number];
/** Valibot schema for {@link Origin}. */
export const OriginSchema = v.picklist(ORIGINS);

/** Authority scopes an actor can hold for a subject (glossary: Authority; protocol §9). */
export const AUTHORITY_SCOPES = [
  "terms.accept",
  "consent.manage",
  "privacy.manage",
  "data.request",
] as const;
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

/** Lifecycle states of a policy version (protocol §5). */
export const POLICY_VERSION_STATES = ["pending", "approved", "published", "rejected"] as const;
/** One of {@link POLICY_VERSION_STATES}. */
export type PolicyVersionState = (typeof POLICY_VERSION_STATES)[number];
/** Valibot schema for {@link PolicyVersionState}. */
export const PolicyVersionStateSchema = v.picklist(POLICY_VERSION_STATES);

/** Documents named by the glossary. A document name is any slug; these are the well-known ones. */
export const DOCUMENTS = ["privacy_notice", "terms", "processing_agreement", "data_use"] as const;
/** One of the well-known {@link DOCUMENTS}. */
export type WellKnownDocument = (typeof DOCUMENTS)[number];
