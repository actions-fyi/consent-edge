/**
 * The record of processing activities, generated from the declarations (legal rule R2: GDPR
 * Art. 30; scope, principle 1: "Declarations are the source").
 */
import type { Hash, Manifest, Timestamp } from "@consentedge/schema";

/** One processing activity: a purpose of an app. */
export interface RopaActivity {
  app: string;
  purpose: string;
  /** What permits the purpose (glossary: Instrument). */
  instrument: string;
  class: string;
  owner: string;
  optional: boolean;
  revision: number;
  /** Whether the deployment has the purpose enabled. */
  enabled: boolean;
  /** The data items the purpose touches and what it does with each. */
  data: { item: string; operations: string[] }[];
  recipients: string[];
  /** ISO 8601 duration; null when the declaration sets no limit. */
  retention: string | null;
  /** The stores that hold items for the purpose. */
  stores: string[];
  /** Hash of the purpose's section, the text shown to subjects; null if it has none. */
  section: Hash | null;
}

/** The record of processing activities of a deployment. */
export interface Ropa {
  generatedAt: Timestamp;
  /** The deployment's template variables that describe the controller (`controller.*`). */
  controller: Record<string, string>;
  /** Identity of the privacy contact; null until setup named one. */
  privacyContact: string | null;
  /** The published manifest each app's activities were read from. */
  manifests: { app: string; hash: Hash; publishedAt: Timestamp | null }[];
  activities: RopaActivity[];
}

/** The activities one published manifest declares. */
export function activitiesOf(manifest: Manifest, enabled: ReadonlySet<string>): RopaActivity[] {
  return manifest.purposes.map((purpose) => ({
    app: manifest.app,
    purpose: purpose.id,
    instrument: purpose.instrument,
    class: purpose.class,
    owner: purpose.owner,
    optional: purpose.optional,
    revision: purpose.revision,
    enabled: enabled.has(purpose.id),
    data: Object.entries(purpose.data).map(([item, operations]) => ({ item, operations })),
    recipients: [...purpose.recipients],
    retention: purpose.retention ?? null,
    stores: manifest.stores
      .filter((store) => Object.values(store.items).some((ids) => ids.includes(purpose.id)))
      .map((store) => store.id),
    section: purpose.section?.hash ?? null,
  }));
}

/** The variables that describe the controller, without the `controller.` prefix. */
export function controllerOf(variables: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(variables)
      .filter(([name]) => name.startsWith("controller."))
      .map(([name, value]) => [name.slice("controller.".length), value]),
  );
}
