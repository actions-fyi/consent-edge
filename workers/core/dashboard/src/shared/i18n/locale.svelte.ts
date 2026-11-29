/**
 * The locale in use and the translation functions bound to it. The choice is kept in the URL's
 * `lang` parameter, not in a cookie or storage: the dashboards store nothing on the device.
 */
import { formatDate, formatDateTime, formatTime } from "./format.ts";
import {
  label as labelIn,
  pickLocale,
  translate,
  type Locale,
  type MessageKey,
  type Params,
} from "./translate.ts";

/** The URL parameter that carries the chosen locale. */
export const LOCALE_PARAM = "lang";

function initial(): Locale {
  if (typeof window === "undefined") return "en";
  const chosen = new URLSearchParams(window.location.search).get(LOCALE_PARAM);
  return pickLocale([chosen, ...navigator.languages]);
}

const current = $state<{ locale: Locale }>({ locale: initial() });

/** The locale in use. */
export function locale(): Locale {
  return current.locale;
}

/** Switches the locale and records the choice in the URL. */
export function setLocale(next: Locale): void {
  current.locale = next;
  if (typeof window === "undefined") return;
  document.documentElement.lang = next;
  const url = new URL(window.location.href);
  url.searchParams.set(LOCALE_PARAM, next);
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

/** The message `key` in the locale in use. */
export function t(key: MessageKey, params?: Params): string {
  return translate(current.locale, key, params);
}

/** The label of an enumeration value in the locale in use. */
export function label(group: string, value: string): string {
  return labelIn(current.locale, group, value);
}

/** A timestamp as a date in the locale in use; a dash for none. */
export function date(timestamp: string | number | null | undefined): string {
  return timestamp === null || timestamp === undefined
    ? "–"
    : formatDate(current.locale, timestamp);
}

/** A timestamp as date and time in the locale in use; a dash for none. */
export function dateTime(timestamp: string | number | null | undefined): string {
  return timestamp === null || timestamp === undefined
    ? "–"
    : formatDateTime(current.locale, timestamp);
}

/** A timestamp as a time of day in the locale in use. */
export function time(timestamp: string | number): string {
  return formatTime(current.locale, timestamp);
}
