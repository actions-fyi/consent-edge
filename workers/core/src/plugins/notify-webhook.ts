/**
 * The built-in notifier (architecture, "Plugins": notifier): posts notifications to a URL.
 */
import { PLUGIN_API_VERSION } from "@consentedge/plugin-api";
import type { Notifier } from "@consentedge/plugin-api";
import { PROTOCOL_HEADER, PROTOCOL_VERSION } from "@consentedge/schema";
import * as v from "valibot";
import { isAcceptableJwksUrl } from "../auth/jwks-cache.ts";

const ConfigSchema = v.strictObject({
  /** Where notifications are posted; absent or null switches the notifier off. */
  url: v.exactOptional(
    v.nullable(
      v.pipe(v.string(), v.maxLength(2000), v.check(isAcceptableJwksUrl, "Expected an https URL")),
    ),
  ),
});

/**
 * The built-in notifier: posts each notification as JSON to a URL the deployer configures, for
 * example a mail or chat service's incoming hook. Without a URL it does nothing. The body holds
 * identifiers only (app slug, version number, hash, tier): no names and no addresses.
 */
export const webhookNotifier: Notifier<v.InferOutput<typeof ConfigSchema>> = {
  apiVersion: PLUGIN_API_VERSION,
  kind: "notifier",
  id: "core.notify-webhook",
  title: "Notify a URL",
  configSchema: ConfigSchema,
  async notify(notification, context) {
    const url = context.config.url;
    if (url === undefined || url === null) return;
    const response = await context.fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
      },
      body: JSON.stringify(notification),
    });
    if (!response.ok) throw new Error("The notification was not accepted");
  },
};
