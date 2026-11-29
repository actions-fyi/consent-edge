/**
 * Identifiers: app slug, subject and purpose (protocol §2).
 *
 * The exact character sets are not in the specification; see the README, "Choices not in the
 * specification".
 */
import * as v from "valibot";
import type { SubjectKind } from "./enums.ts";

const SLUG = "[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?";
const OPAQUE_ID = "[A-Za-z0-9._~-]{1,128}";
const APP_PATTERN = new RegExp(`^${SLUG}$`);
const SUBJECT_PATTERN = new RegExp(
  `^(?:device:(${OPAQUE_ID})|(person|org):(${SLUG})/(${OPAQUE_ID}))$`,
);
const PURPOSE_PATTERN = new RegExp(`^(${SLUG})/(${SLUG})(?:/(${SLUG}))?$`);

/** The first segment of catalogue purposes, `cat/<vendor>/<name>`. Not available as an app slug. */
export const CATALOGUE_PREFIX = "cat";

/** An app slug, e.g. `example`. */
export type AppSlug = string;
/** A subject ID, e.g. `device:sub_3kTm`, `person:example/8841`, `org:example/inst_5512`. */
export type SubjectId = string;
/** A purpose ID, e.g. `example/ai-summaries` or `cat/vendor/analytics`. */
export type PurposeId = string;

/** True for an app slug: 1 to 64 of `a-z`, `0-9`, `-`, not starting or ending with `-`, not `cat`. */
export function isAppSlug(value: unknown): value is AppSlug {
  return typeof value === "string" && APP_PATTERN.test(value) && value !== CATALOGUE_PREFIX;
}

/** Valibot schema for an app slug (protocol §2). */
export const AppSlugSchema = v.pipe(
  v.string(),
  v.check((value: string) => isAppSlug(value), "Expected an app slug"),
);

/** The parts of a subject ID. */
export type ParsedSubject =
  | { kind: "device"; id: string }
  | { kind: "person" | "organisation"; app: AppSlug; id: string };

/**
 * Parses a subject ID (protocol §2). Returns `undefined` if it is not well-formed.
 *
 * Forms: `device:<id>`, `person:<app>/<id>`, `org:<app>/<id>`. `<id>` is 1 to 128 characters of
 * `A-Z a-z 0-9 . _ ~ -`.
 */
export function parseSubject(value: string): ParsedSubject | undefined {
  const match = SUBJECT_PATTERN.exec(value);
  if (!match) return undefined;
  const [, deviceId, prefix, app, id] = match;
  if (deviceId !== undefined) return { kind: "device", id: deviceId };
  if (app === undefined || id === undefined || !isAppSlug(app)) return undefined;
  return { kind: prefix === "org" ? "organisation" : "person", app, id };
}

/** Formats a subject ID from its parts (protocol §2). Throws a `TypeError` if a part is invalid. */
export function formatSubject(subject: ParsedSubject): SubjectId {
  const value =
    subject.kind === "device"
      ? `device:${subject.id}`
      : `${subject.kind === "organisation" ? "org" : "person"}:${subject.app}/${subject.id}`;
  if (!isSubject(value)) throw new TypeError(`Not a valid subject: ${value}`);
  return value;
}

/** True for a well-formed subject ID (protocol §2). */
export function isSubject(value: unknown): value is SubjectId {
  return typeof value === "string" && parseSubject(value) !== undefined;
}

/** The kind of a subject ID, or `undefined` if it is not well-formed. */
export function subjectKind(value: string): SubjectKind | undefined {
  return parseSubject(value)?.kind;
}

/** The app a person or organisation subject belongs to. `undefined` for devices and invalid IDs. */
export function subjectApp(value: string): AppSlug | undefined {
  const parsed = parseSubject(value);
  return parsed && parsed.kind !== "device" ? parsed.app : undefined;
}

/** Valibot schema for a subject ID of any kind (protocol §2). */
export const SubjectSchema = v.pipe(
  v.string(),
  v.check((value: string) => isSubject(value), "Expected a subject ID"),
);

/** Valibot schema for a subject ID of kind person. Actors are always persons (glossary: Actor). */
export const PersonSubjectSchema = v.pipe(
  v.string(),
  v.check((value) => subjectKind(value) === "person", "Expected a person subject ID"),
);

/** Valibot schema for a subject ID of kind organisation. */
export const OrganisationSubjectSchema = v.pipe(
  v.string(),
  v.check((value) => subjectKind(value) === "organisation", "Expected an organisation subject ID"),
);

/** The parts of a purpose ID. */
export type ParsedPurpose =
  | { catalogue: false; app: AppSlug; name: string }
  | { catalogue: true; vendor: string; name: string };

/**
 * Parses a purpose ID (protocol §2). Returns `undefined` if it is not well-formed.
 *
 * Forms: `<app>/<name>` and `cat/<vendor>/<name>`. Vendor and name are slugs like the app slug.
 */
export function parsePurpose(value: string): ParsedPurpose | undefined {
  const match = PURPOSE_PATTERN.exec(value);
  if (!match) return undefined;
  const [, first, second, third] = match;
  if (first === undefined || second === undefined) return undefined;
  if (first === CATALOGUE_PREFIX) {
    return third === undefined ? undefined : { catalogue: true, vendor: second, name: third };
  }
  return third === undefined ? { catalogue: false, app: first, name: second } : undefined;
}

/** Formats a purpose ID from its parts (protocol §2). Throws a `TypeError` if a part is invalid. */
export function formatPurpose(purpose: ParsedPurpose): PurposeId {
  const value = purpose.catalogue
    ? `${CATALOGUE_PREFIX}/${purpose.vendor}/${purpose.name}`
    : `${purpose.app}/${purpose.name}`;
  if (!isPurpose(value)) throw new TypeError(`Not a valid purpose: ${value}`);
  return value;
}

/** True for a well-formed purpose ID (protocol §2). */
export function isPurpose(value: unknown): value is PurposeId {
  return typeof value === "string" && parsePurpose(value) !== undefined;
}

/** Valibot schema for a purpose ID (protocol §2). */
export const PurposeIdSchema = v.pipe(
  v.string(),
  v.check((value: string) => isPurpose(value), "Expected a purpose ID"),
);
