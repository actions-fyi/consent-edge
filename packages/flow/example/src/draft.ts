/**
 * The newsletter draft: what the first step produces and the queue carries. Shared by the plain
 * and the flow version of the route.
 */
import * as v from "valibot";

/** Valibot schema for a draft. */
export const DraftSchema = v.strictObject({
  to: v.string(),
  locale: v.string(),
  subject: v.string(),
});
/** One newsletter, addressed and ready to hand to the mailer. */
export type Draft = v.InferOutput<typeof DraftSchema>;

/** Valibot schema for the current edition, as the edition service answers. */
export const EditionSchema = v.strictObject({ title: v.string() });
/** The current edition of the newsletter. */
export type Edition = v.InferOutput<typeof EditionSchema>;

/** Where the edition comes from and where drafts go. Local test handlers answer both. */
export const EDITION_URL = "https://edition.test/current";
/** The mailer's endpoint. */
export const MAILER_URL = "https://mailer.test/send";

/** The subject ID of a user of the example app. */
export function userSubject(id: string | number): string {
  return `person:example/${id}`;
}
