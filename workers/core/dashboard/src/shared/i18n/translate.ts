/**
 * The message catalogue: every text a user sees, in English and German. Pure functions; the
 * current locale is kept in `locale.svelte.ts`.
 */
import { de } from "./messages.de.ts";
import { en } from "./messages.en.ts";

/** The key of a message. English is the reference: every other catalogue has exactly its keys. */
export type MessageKey = keyof typeof en;

/** A complete catalogue. */
export type Catalogue = Readonly<Record<MessageKey, string>>;

/** The locales the dashboards are written in. */
export const LOCALES = ["en", "de"] as const;
/** One of {@link LOCALES}. */
export type Locale = (typeof LOCALES)[number];

/** The catalogues by locale. */
export const CATALOGUES: Readonly<Record<Locale, Catalogue>> = { en, de };

/** What each locale calls itself. */
export const LOCALE_NAMES: Readonly<Record<Locale, string>> = { en: "English", de: "Deutsch" };

/** Values for the `{name}` placeholders of a message. */
export type Params = Readonly<Record<string, string | number>>;

/**
 * The first of the requested languages the dashboards are written in; English if none is.
 * `de-AT` matches `de`.
 */
export function pickLocale(requested: readonly (string | null | undefined)[]): Locale {
  for (const tag of requested) {
    const language = tag?.toLowerCase().split("-")[0];
    const found = LOCALES.find((locale) => locale === language);
    if (found) return found;
  }
  return "en";
}

/** Fills the `{name}` placeholders of a template. An unknown placeholder is left as it is. */
export function fill(template: string, params: Params = {}): string {
  return template.replaceAll(/\{(\w+)\}/g, (whole, name: string) =>
    name in params ? String(params[name]) : whole,
  );
}

/** The message `key` in `locale`, with its placeholders filled. */
export function translate(locale: Locale, key: MessageKey, params?: Params): string {
  return fill(CATALOGUES[locale][key], params);
}

/** True if the catalogue has a message with this key. */
export function isMessageKey(key: string): key is MessageKey {
  return Object.hasOwn(en, key);
}

/**
 * The label of a value of an enumeration, e.g. `label(locale, "instrument", "consent")` for the
 * message `instrument.consent`. A value the catalogue does not know is shown as it is, so that a
 * newer core never makes a view fail.
 */
export function label(locale: Locale, group: string, value: string): string {
  const key = `${group}.${value}`;
  return isMessageKey(key) ? translate(locale, key) : value;
}

/** The placeholders a template uses, sorted. */
export function placeholders(template: string): string[] {
  return [...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1] ?? "").toSorted();
}
