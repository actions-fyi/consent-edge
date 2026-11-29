/**
 * The example's flow definition: the manifest, the recipients' hosts, the stores and the request
 * inputs. This module and `open.ts` are the only ones of the converted routes that name bindings.
 */
import * as v from "valibot";
import { defineFlow, field, text } from "../../src/index.ts";
import { DraftSchema, EditionSchema, userSubject } from "./draft.ts";
import { manifest } from "./manifest.ts";

/** The flow definition of the example app. */
export const app = defineFlow(manifest, {
  cohortThreshold: 50,
  recipients: {
    mailer: ["mailer.test"],
    "sms-gateway": ["sms.test"],
    "crash-collector": ["crashes.test"],
    "partner-network": ["partners.test"],
  },
});

/** The `users` table. `id` is the subject key and is not a data item of its own. */
export const users = app.d1("d1:users", {
  binding: "DB",
  table: "users",
  columns: { email: text("contact.email"), locale: text("profile.locale") },
  subject: userSubject,
});

/** The queue between composing and delivering a newsletter. */
export const jobs = app.queue("queue:newsletter-jobs", { binding: "JOBS", schema: DraftSchema });

/** The service that knows the current edition. Its answer is about nobody. */
export const edition = app.external("http:edition", {
  hosts: ["edition.test"],
  schema: EditionSchema,
});

/** Where the locale statistics rest. */
export const stats = app.kv("kv:stats", {
  binding: "STATS",
  schema: v.record(v.string(), v.number()),
});

/** The body of `PUT /users/:id`. */
export const profileInput = app.input("request:profile", {
  email: field("contact.email", v.pipe(v.string(), v.email(), v.maxLength(254))),
  locale: field("profile.locale", v.pipe(v.string(), v.regex(/^[a-z]{2}(-[A-Z]{2})?$/))),
});
