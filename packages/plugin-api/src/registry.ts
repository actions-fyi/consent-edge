/**
 * The registry: the plugins a build of core carries. Workers cannot load code at runtime, so the
 * set is fixed when core is built (see `generate.ts`).
 */
import { toJsonSchema } from "@valibot/to-json-schema";
import * as v from "valibot";
import { PLUGIN_KINDS, type Plugin, type PluginKind, type PluginOfKind } from "./plugins.ts";
import { PLUGIN_API_VERSION } from "./version.ts";

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** Thrown when a plugin cannot be registered or configured. */
export class PluginError extends Error {
  override readonly name = "PluginError";
  /** The plugin concerned. */
  readonly plugin: string;

  constructor(plugin: string, message: string) {
    super(`Plugin ${plugin}: ${message}`);
    this.plugin = plugin;
  }
}

/**
 * Returns the plugin unchanged. It exists for the types: `definePlugin({...})` checks the object
 * against its kind's interface and infers the configuration type from `configSchema`.
 */
export function definePlugin<const P extends Plugin>(plugin: P): P {
  return plugin;
}

/** A validation failure of a plugin's configuration: where, and what is expected. */
export interface ConfigIssue {
  path: string;
  message: string;
}

/** The result of {@link PluginRegistry.configure}. */
export type ConfigResult = { ok: true; config: unknown } | { ok: false; issues: ConfigIssue[] };

/** The plugins of a build. */
export interface PluginRegistry {
  /** All plugins, in registration order. */
  readonly all: readonly Plugin[];
  /** The plugins of one kind. */
  ofKind<Kind extends PluginKind>(kind: Kind): PluginOfKind<Kind>[];
  /** The plugin with this ID, or undefined. */
  get(id: string): Plugin | undefined;
  /** Parses a configuration with the plugin's schema. Throws `PluginError` for an unknown ID. */
  configure(id: string, config: unknown): ConfigResult;
  /**
   * The plugin's configuration schema as JSON Schema, for the dashboard's settings form. Null if
   * the schema uses something JSON Schema cannot express.
   */
  configJsonSchema(id: string): Record<string, unknown> | null;
}

/**
 * Builds the registry. Throws `PluginError` if a plugin was written against another version of
 * these interfaces, has an unknown kind or a malformed ID, or if two plugins share an ID.
 */
export function createRegistry(plugins: readonly Plugin[]): PluginRegistry {
  const byId = new Map<string, Plugin>();
  for (const plugin of plugins) {
    const id = typeof plugin?.id === "string" ? plugin.id : "(unnamed)";
    if (!ID_PATTERN.test(id)) throw new PluginError(id, "the ID is malformed");
    if (plugin.apiVersion !== PLUGIN_API_VERSION) {
      throw new PluginError(
        id,
        `written against plugin API ${String(plugin.apiVersion)}, this build has ${PLUGIN_API_VERSION}`,
      );
    }
    if (!(PLUGIN_KINDS as readonly string[]).includes(plugin.kind)) {
      throw new PluginError(id, "unknown kind");
    }
    if (typeof plugin.configSchema !== "object" || plugin.configSchema === null) {
      throw new PluginError(id, "a configuration schema is required");
    }
    if (byId.has(id)) throw new PluginError(id, "registered twice");
    byId.set(id, plugin);
  }
  const all = [...byId.values()];
  const required = (id: string): Plugin => {
    const plugin = byId.get(id);
    if (!plugin) throw new PluginError(id, "not registered");
    return plugin;
  };
  return {
    all,
    ofKind: <Kind extends PluginKind>(kind: Kind) =>
      all.filter((plugin): plugin is PluginOfKind<Kind> => plugin.kind === kind),
    get: (id) => byId.get(id),
    configure(id, config) {
      const result = v.safeParse(required(id).configSchema, config);
      if (result.success) return { ok: true, config: result.output };
      return {
        ok: false,
        issues: result.issues.map((issue) => ({
          path: v.getDotPath(issue) ?? "",
          // Valibot's messages end in what was received; a configuration value is not echoed.
          message: issue.message.replace(/(?: but received|: Received) [\s\S]*$/, ""),
        })),
      };
    },
    configJsonSchema(id) {
      try {
        return toJsonSchema(required(id).configSchema, { errorMode: "ignore" }) as Record<
          string,
          unknown
        >;
      } catch (error) {
        if (error instanceof PluginError) throw error;
        return null;
      }
    },
  };
}
