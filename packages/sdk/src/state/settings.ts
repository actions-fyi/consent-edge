/**
 * The two periods of the site (protocol §7, "Validity and asking again"), as the app last read
 * them from core (protocol §11, "Site settings"). Core is the one place they are kept. Until the
 * app has read them, the `consentValidity` option or the defaults stand in.
 */
import {
  DEFAULT_ASK_AGAIN_LEAD,
  DEFAULT_CONSENT_VALIDITY,
  durationSeconds,
  grantExpiry,
  SiteSettingsSchema,
  type GrantExpiry,
} from "@consentedge/schema";
import * as v from "valibot";
import { getSiteSettings } from "../core-client.ts";
import { getMeta, META, setMeta } from "../db/meta.ts";
import type { Instance } from "../instance.ts";

/** The validity of a consent and the ask-again lead, as ISO 8601 durations. */
export interface Periods {
  validity: string;
  askAgainLead: string;
}

const KEY = "periods";
/** No lead: the party is asked again only once the consent has expired. */
const NO_LEAD = "PT0S";

interface Cached {
  readAt: number;
  periods: Periods;
}

/**
 * The periods without an answer from core: the validity of the options, and the default lead,
 * or none when the validity is not longer than the default lead (protocol §11).
 */
function fallback(inst: Instance): Periods {
  const validity = inst.options.consentValidity ?? DEFAULT_CONSENT_VALIDITY;
  const fits = durationSeconds(DEFAULT_ASK_AGAIN_LEAD) < durationSeconds(validity);
  return { validity, askAgainLead: fits ? DEFAULT_ASK_AGAIN_LEAD : NO_LEAD };
}

/** The periods local decisions are made with. */
export async function periods(inst: Instance): Promise<Periods> {
  const cached = inst.cache.get(KEY) as Cached | undefined;
  if (cached && inst.now() - cached.readAt < inst.cacheTtlMs) return cached.periods;
  await inst.ready();
  const stored = await getMeta(inst, META.settings);
  let found = fallback(inst);
  if (stored !== undefined) {
    const parsed = v.safeParse(SiteSettingsSchema, JSON.parse(stored));
    if (parsed.success) {
      found = { validity: parsed.output.validity, askAgainLead: parsed.output.askAgainLead };
    }
  }
  inst.cache.set(KEY, { readAt: inst.now(), periods: found } satisfies Cached);
  return found;
}

/** The two periods at this moment, for `computeGrant` and `computeConsentState`. */
export async function expiryNow(inst: Instance): Promise<GrantExpiry> {
  return grantExpiry(await periods(inst), inst.now());
}

/**
 * Reads the site's settings from core and stores them. Core answering "not found" leaves what
 * is stored alone.
 */
export async function refreshSettings(inst: Instance): Promise<void> {
  const settings = await getSiteSettings(inst);
  if (!settings) return;
  await setMeta(inst, META.settings, JSON.stringify(settings));
  inst.cache.delete(KEY);
}
