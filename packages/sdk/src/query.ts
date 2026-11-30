/**
 * The consent query: whether a declaration or a feature may run, for the current party or for
 * an opaque user ID, so that the app can leave a feature out up front.
 */
import {
  formatSubject,
  unknownJurisdiction,
  type EntitlementDecision,
  type Jurisdiction,
  type StoredEvent,
  type SubjectId,
} from "@consentedge/schema";
import { decide, decideLocally } from "./decide.ts";
import { ConfigurationError } from "./errors.ts";
import type { Instance } from "./instance.ts";
import { jurisdictionOfCode } from "./party.ts";
import type { DeclarationId, FeatureId } from "./register.ts";
import { currentScope } from "./scope.ts";
import { subjectEvents } from "./state/events.ts";
import { inForce } from "./state/policy.ts";

/** Whether a declaration may run for a party now, and why not (protocol §8). */
export interface ConsentAnswer {
  declaration: string;
  entitled: boolean;
  reason: EntitlementDecision["reason"];
  /** For `dependency_not_entitled`: the dependency that is not entitled. */
  dependency?: string;
}

/** Whether a feature may run: it may when every declaration it needs is entitled. */
export interface FeatureAnswer {
  feature: string;
  entitled: boolean;
  declarations: ConsentAnswer[];
}

/** Whom a query for an opaque user ID is about. */
export interface UserQuery {
  /** The app's opaque ID of the person. */
  user: string;
  /**
   * The organisation the person is a member of. Without it the `organisationOf` option is asked
   * when a declaration is about an organisation's data.
   */
  organisation?: string | null;
  /** Where the person is, e.g. `DE` or `US-CA`. Without it, the place of their latest consent. */
  region?: string;
}

function featureDeclarations(inst: Instance, feature: string): readonly string[] {
  const features = inst.options.features ?? {};
  const declarations = Object.hasOwn(features, feature) ? features[feature] : undefined;
  if (!declarations) throw new ConfigurationError(`The features option has no feature ${feature}`);
  return declarations;
}

/**
 * Whether a declaration may run for the party of the current request. The same decision as the
 * one made when code marked with `declaration(id)` is about to run.
 */
export async function consentTo(declaration: DeclarationId): Promise<ConsentAnswer> {
  return decide(currentScope(), declaration);
}

/** Whether a feature may run for the party of the current request. */
export async function consentToFeature(feature: FeatureId): Promise<FeatureAnswer> {
  const scope = currentScope();
  const declarations: ConsentAnswer[] = [];
  for (const id of featureDeclarations(scope.inst, feature)) {
    declarations.push(await decide(scope, id));
  }
  return { feature, entitled: declarations.every((answer) => answer.entitled), declarations };
}

/** The place of a party's latest consent record, as far as the records say; else unknown. */
function jurisdictionOfRecords(events: readonly StoredEvent[]): Jurisdiction {
  const latest = events.findLast((event) => event.type === "consent");
  return latest?.context?.region === undefined
    ? unknownJurisdiction()
    : jurisdictionOfCode(latest.context.region);
}

function subjectFor(inst: Instance, kind: "person" | "organisation", id: string): SubjectId {
  try {
    return formatSubject({ kind, app: inst.app, id });
  } catch {
    throw new ConfigurationError(`A ${kind} is named by an opaque ID (protocol §2)`);
  }
}

async function decideForUser(
  inst: Instance,
  query: UserQuery,
  declaration: string,
  cache: Map<SubjectId, Promise<StoredEvent[]>>,
): Promise<ConsentAnswer> {
  if (!inst.declarations.has(declaration)) {
    throw new ConfigurationError(`The build has no declaration ${declaration}`);
  }
  // A check concerns one party: the owner side of the declaration (protocol §8).
  const policy = await inForce(inst);
  const owner =
    policy.declarations.find((entry) => entry.id === declaration)?.owner ??
    inst.declarations.get(declaration)?.owner;
  let subject: SubjectId;
  if (owner === "organisation") {
    const organisation =
      query.organisation === undefined
        ? ((await inst.options.organisationOf?.(query.user)) ?? null)
        : query.organisation;
    // A person who belongs to no organisation has nobody to be checked against.
    if (organisation === null) return { declaration, entitled: false, reason: "wrong_party_kind" };
    subject = subjectFor(inst, "organisation", organisation);
  } else {
    subject = subjectFor(inst, "person", query.user);
  }
  let events = cache.get(subject);
  if (!events) {
    events = subjectEvents(inst, subject);
    cache.set(subject, events);
  }
  const records = await events;
  return decideLocally(inst, {
    declaration,
    subject,
    events: records,
    jurisdiction:
      query.region === undefined
        ? jurisdictionOfRecords(records)
        : jurisdictionOfCode(query.region),
    gpc: false,
  });
}

function asQuery(user: string | UserQuery): UserQuery {
  return typeof user === "string" ? { user } : user;
}

/**
 * Whether a declaration may run for a user, named by the app's opaque ID, from the app's own
 * records. No request of that user is needed: it serves lists, background work and screens
 * about other users.
 *
 * A declaration about a person's data is checked against the person. A declaration about an
 * organisation's data is checked against the organisation the person is a member of: members
 * have no consent of their own.
 */
export async function userConsentTo(
  user: string | UserQuery,
  declaration: DeclarationId,
): Promise<ConsentAnswer> {
  return decideForUser(currentScope().inst, asQuery(user), declaration, new Map());
}

/** Whether a feature may run for a user, named by the app's opaque ID. See `userConsentTo`. */
export async function userConsentToFeature(
  user: string | UserQuery,
  feature: FeatureId,
): Promise<FeatureAnswer> {
  const { inst } = currentScope();
  const cache = new Map<SubjectId, Promise<StoredEvent[]>>();
  const declarations: ConsentAnswer[] = [];
  for (const id of featureDeclarations(inst, feature)) {
    declarations.push(await decideForUser(inst, asQuery(user), id, cache));
  }
  return { feature, entitled: declarations.every((answer) => answer.entitled), declarations };
}
