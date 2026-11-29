/**
 * The example's processors. Each is the flow version of a plain function; the two newsletter
 * steps have their plain twins in `plain.ts`.
 */
import { app } from "./app.ts";
import { MAILER_URL } from "./draft.ts";
import type { Draft, Edition } from "./draft.ts";

/** Step one: address the current edition to one user. */
// ceremony:flow:compose:start
export const compose = app.processor({
  id: "newsletter.compose",
  purpose: "example/newsletter",
  input: { email: "contact.email", locale: "profile.locale", edition: "newsletter.edition" },
  output: "newsletter.draft",
  run({ email, locale, edition }: { email: string; locale: string; edition: Edition }): Draft {
    const greeting = locale.startsWith("de") ? "Neu" : "New";
    return { to: email, locale, subject: `${greeting}: ${edition.title}` };
  },
});
// ceremony:flow:compose:end

/** Step two: hand the draft to the mailer. */
// ceremony:flow:deliver:start
export const deliver = app.processor({
  id: "newsletter.deliver",
  purpose: "example/newsletter",
  input: { draft: "newsletter.draft" },
  sink: "mailer",
  async run({ draft }: { draft: Draft }, ctx): Promise<number> {
    const response = await ctx.fetch(MAILER_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(draft),
    });
    if (!response.ok) throw new Error(`mailer answered ${response.status}`);
    return response.status;
  },
});
// ceremony:flow:deliver:end

/** What `GET /me/:id` answers with: the user's own profile. */
export const profile = app.processor({
  id: "account.profile",
  purpose: "example/account",
  input: { email: "contact.email", locale: "profile.locale" },
  run: (input: { email: string; locale: string }) => input,
});

/** How many users per locale. Lowers: the output names no one. */
export const localeCounts = app.processor({
  id: "stats.locales",
  purpose: "example/usage-stats",
  input: { locales: "profile.locale" },
  output: "usage.locale_counts",
  lowers: { to: "aggregate", reason: "Counts per locale only, no identifiers" },
  run({ locales }: { locales: string[] }): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const locale of locales) counts[locale] = (counts[locale] ?? 0) + 1;
    return counts;
  },
});
