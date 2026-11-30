/**
 * `@consentedge/plugin-api`: the extension interfaces of consentedge (architecture, "Plugins").
 * Protocol types come from `@consentedge/schema`.
 */
export { PLUGIN_API_VERSION } from "./version.ts";
export type { PluginApiVersion } from "./version.ts";
export type {
  DeploymentFacts,
  FactsFacade,
  PluginCache,
  PluginContext,
  PluginFetch,
} from "./facade.ts";
export { PLUGIN_KINDS } from "./plugins.ts";
export type {
  ConsentSync,
  DashboardPanel,
  Detection,
  DetectionSource,
  EvidenceDocument,
  EvidenceExport,
  EvidenceItem,
  FormBlock,
  GrantChange,
  Notification,
  Notifier,
  PanelBlock,
  Plugin,
  PluginBase,
  PluginKind,
  PluginOfKind,
  StatusBlock,
  StorageAdapter,
  TableBlock,
} from "./plugins.ts";
export { createRegistry, definePlugin, PluginError } from "./registry.ts";
export type { ConfigIssue, ConfigResult, PluginRegistry } from "./registry.ts";
export { parsePluginList, PLUGINS_VARIABLE, renderPluginModule } from "./generate.ts";
