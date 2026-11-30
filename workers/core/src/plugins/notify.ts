/**
 * Notifications (architecture, "Plugins": notifier). Core tells the notifier plugins of the
 * build about a policy version that awaits approval or came into force. This runs in the queue
 * consumer, never in a request.
 */
import type { Notification } from "@consentedge/plugin-api";
import type { Deps } from "../env.ts";
import type { SettingsStore } from "../store/index.ts";
import { pluginContext, pluginRegistry } from "./registry.ts";

/**
 * Hands a notification to every notifier plugin. A plugin whose stored configuration does not
 * parse is skipped. Returns false when a plugin threw: the queue then delivers the notification
 * again, to every plugin, so a notifier must cope with a repeat.
 */
export async function notifyAll(
  store: SettingsStore,
  deps: Pick<Deps, "send" | "now">,
  cache: KVNamespace,
  notification: Notification,
): Promise<boolean> {
  const registry = pluginRegistry();
  const notifiers = registry.ofKind("notifier");
  if (notifiers.length === 0) return true;
  const configs = (await store.getSetting("plugin_config")) ?? {};
  let delivered = true;
  for (const plugin of notifiers) {
    const config = registry.configure(plugin.id, configs[plugin.id] ?? {});
    if (!config.ok) continue;
    try {
      await plugin.notify(notification, pluginContext(plugin.id, config.config, deps, cache));
    } catch {
      delivered = false;
    }
  }
  return delivered;
}
