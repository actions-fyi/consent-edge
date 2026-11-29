/**
 * Collection checks (undeclared input fields are dropped): a filter for request
 * bodies that keeps only the fields a route is declared to collect.
 */
import type { Instrument, Purpose, PurposeId, SubjectId } from "@consentedge/schema";
import type { Context } from "./context.ts";
import { purposesForRoute } from "./declared.ts";
import { evaluate, loadCheckParties, type CheckOptions } from "./entitlements.ts";
import type { PromptSection } from "./prompts.ts";
import { loadSnapshot } from "./state/snapshot.ts";

/** Options of {@link filterInput}. */
export interface FilterOptions extends CheckOptions {
  /**
   * Which data item each body field carries, e.g. `{ email: "contact.email" }`. A field that is
   * not listed is taken to carry the data item of its own name.
   */
  fields?: Readonly<Record<string, string>>;
  /**
   * The subject the input is about. With it, a field is kept only if a purpose that collects its
   * data item on this route is entitled for the subject. Without it, the declaration alone
   * decides.
   */
  subject?: SubjectId;
}

/** Result of {@link filterInput}. */
export interface FilteredInput<T> {
  /** The body with only the declared fields. */
  value: Partial<T>;
  /** Names of the fields that were dropped. Field names only, never values. */
  dropped: string[];
}

/**
 * Drops the fields of a request body that the route is not declared to collect.
 *
 * The declared inputs of a route are the data items with the operation `collect` in the purposes
 * of the published manifest whose `routes` cover the path. Only the top level of the body is
 * looked at; a kept field is kept whole.
 */
export async function filterInput<T extends Record<string, unknown>>(
  ctx: Context,
  route: string,
  body: T,
  options: FilterOptions = {},
): Promise<FilteredInput<T>> {
  const snapshot = await loadSnapshot(ctx);
  const parties =
    options.subject === undefined
      ? undefined
      : await loadCheckParties(ctx, options.subject, options);
  const collected = new Set<string>();
  for (const purpose of purposesForRoute(snapshot.manifest, route)) {
    if (parties && !evaluate(ctx, snapshot, parties, purpose.id).entitled) continue;
    for (const [item, operations] of Object.entries(purpose.data)) {
      if (operations.includes("collect")) collected.add(item);
    }
  }
  const value: Record<string, unknown> = {};
  const dropped: string[] = [];
  for (const [field, content] of Object.entries(body)) {
    const item = options.fields?.[field] ?? field;
    if (collected.has(item)) value[field] = content;
    else dropped.push(field);
  }
  return { value: value as Partial<T>, dropped };
}

/** What one purpose does with a form field, to show next to the field (legal rule N3). */
export interface FieldPurpose {
  purpose: PurposeId;
  instrument: Instrument;
  optional: boolean;
  /** How long the data is kept, as declared (e.g. `P90D`); absent if the purpose declares none. */
  retention?: string;
  /** Who receives data for this purpose. */
  recipients: string[];
  /** The purpose's section, with the text compiled into the app. */
  section?: PromptSection;
}

function fieldPurpose(ctx: Context, purpose: Purpose): FieldPurpose {
  const notice: FieldPurpose = {
    purpose: purpose.id,
    instrument: purpose.instrument,
    optional: purpose.optional,
    recipients: [...purpose.recipients],
  };
  if (purpose.retention !== undefined) notice.retention = purpose.retention;
  if (purpose.section) {
    const text = ctx.generated.sections[purpose.section.hash];
    notice.section = { hash: purpose.section.hash, path: purpose.section.path };
    if (text !== undefined) notice.section.text = text;
  }
  return notice;
}

/** The notice for one form field. */
export interface FieldNotice {
  /** The body field. */
  field: string;
  /** The data item it carries. */
  item: string;
  /** The purposes that collect the item on this route. Empty: the field is not declared. */
  purposes: FieldPurpose[];
}

/**
 * For each field of a form on a route: why it is collected, for how long it is kept and who
 * receives it (legal rule N3: information at the point of collection). From the published
 * manifest; the text comes from the sections compiled into the app.
 *
 * `fields` maps body fields to data items, as in {@link filterInput}; an array lists fields that
 * carry the data item of their own name.
 */
export async function fieldNotices(
  ctx: Context,
  route: string,
  fields: readonly string[] | Readonly<Record<string, string>>,
): Promise<FieldNotice[]> {
  const snapshot = await loadSnapshot(ctx);
  const purposes = purposesForRoute(snapshot.manifest, route);
  const entries: [string, string][] = Array.isArray(fields)
    ? fields.map((field): [string, string] => [field, field])
    : Object.entries(fields);
  return entries.map(([field, item]) => ({
    field,
    item,
    purposes: purposes
      .filter((purpose) => purpose.data[item]?.includes("collect"))
      .map((purpose) => fieldPurpose(ctx, purpose)),
  }));
}
