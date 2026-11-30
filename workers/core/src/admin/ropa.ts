/**
 * The record of processing activities, generated from the declarations of the policy versions
 * in force: one activity per declaration.
 */
import type { DeclarationSnapshot, Timestamp } from "@consentedge/schema";
import type { PolicyRow } from "../store/index.ts";

/** One processing activity: a declaration of an app's policy in force. */
export interface RopaActivity {
  app: string;
  declaration: string;
  revision: number;
  /** Whose data it is: a person's, an organisation's, or public. */
  owner: DeclarationSnapshot["owner"];
  category: string;
  /** Optional means: it runs only with consent. */
  optional: boolean;
  /** Data items with what is done with each. */
  data: DeclarationSnapshot["data"];
  recipients: string[];
  /** Outbound hosts and script sources. */
  hosts: string[];
  scripts: string[];
  /** ISO 8601 duration; null means no limit is declared. */
  retention: string | null;
  /** Where it applies; empty means everywhere. */
  jurisdiction: string[];
  cookies: string[];
  storage: string[];
}

/** The record of processing activities. */
export interface Ropa {
  generatedAt: Timestamp;
  /** The privacy contact of the deployment. */
  privacyContact: string | null;
  /** The template variable values of the deployment, e.g. the controller's contact details. */
  variables: Record<string, string>;
  /** The policy versions the activities are taken from. */
  policies: { app: string; number: number; root: string; effectiveAt: string | null }[];
  activities: RopaActivity[];
}

/** The activities of one policy version in force, in the order of its declarations. */
export function activitiesOf(row: PolicyRow): RopaActivity[] {
  return row.version.declarations.map((declaration) => ({
    app: row.version.app,
    declaration: declaration.id,
    revision: declaration.revision,
    owner: declaration.owner,
    category: declaration.category,
    optional: declaration.optional,
    data: declaration.data,
    recipients: declaration.recipients,
    hosts: declaration.hosts,
    scripts: declaration.scripts,
    retention: declaration.retention ?? null,
    jurisdiction: declaration.jurisdiction,
    cookies: declaration.cookies,
    storage: declaration.storage,
  }));
}
