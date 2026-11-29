/**
 * The version of the plugin interfaces. It is separate from the protocol version: a plugin is
 * compiled into core, it does not talk to it over HTTP.
 */

/** The version of the interfaces in this package. `0` means unstable. */
export const PLUGIN_API_VERSION = 0;
/** The type of {@link PLUGIN_API_VERSION}. */
export type PluginApiVersion = typeof PLUGIN_API_VERSION;
