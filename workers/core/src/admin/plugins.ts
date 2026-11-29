/**
 * Plugins in the admin API: what this build carries, their configuration, and evidence exports
 * (architecture, "Plugins").
 */
import { toTimestamp } from "@consentedge/schema";
import { Hono } from "hono";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import { jsonBody } from "../http/validate.ts";
import { factsFacade, pluginContext, pluginRegistry } from "../plugins/registry.ts";

/** Listing and configuring plugins; running evidence exports. */
export function pluginAdminRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  routes.get("/plugins", async (c) => {
    const registry = pluginRegistry();
    const configs = (await c.var.store.getSetting("plugin_config")) ?? {};
    return c.json({
      plugins: registry.all.map((plugin) => ({
        id: plugin.id,
        kind: plugin.kind,
        title: plugin.title,
        apiVersion: plugin.apiVersion,
        config: configs[plugin.id] ?? null,
        /** JSON Schema of the configuration, for the settings form; null if not expressible. */
        configSchema: registry.configJsonSchema(plugin.id),
      })),
    });
  });

  routes.put("/plugins/:id/config", async (c) => {
    const registry = pluginRegistry();
    const id = c.req.param("id");
    if (!registry.get(id)) throw new HttpProblem("not_found", { detail: "No such plugin." });
    const result = registry.configure(id, await jsonBody(c));
    if (!result.ok) {
      throw new HttpProblem("invalid_request", {
        detail: "The configuration is not valid.",
        extensions: { issues: result.issues },
      });
    }
    const configs = (await c.var.store.getSetting("plugin_config")) ?? {};
    await c.var.store.putSetting(
      "plugin_config",
      { ...configs, [id]: result.config },
      toTimestamp(c.var.deps.now()),
    );
    return c.json({ id, config: result.config });
  });

  routes.get("/evidence", (c) =>
    c.json({
      exports: pluginRegistry()
        .ofKind("evidence-export")
        .map(({ id, title, framework }) => ({ id, title, framework })),
    }),
  );

  routes.get("/evidence/:id", async (c) => {
    const registry = pluginRegistry();
    const plugin = registry.ofKind("evidence-export").find((p) => p.id === c.req.param("id"));
    if (!plugin) throw new HttpProblem("not_found", { detail: "No such evidence export." });
    const configs = (await c.var.store.getSetting("plugin_config")) ?? {};
    const config = registry.configure(plugin.id, configs[plugin.id] ?? {});
    if (!config.ok) {
      throw new HttpProblem("conflict", { detail: "The plugin is not configured." });
    }
    const document = await plugin.export(
      factsFacade(c.var.store, c.env.ARCHIVE, c.var.config, c.var.deps.now()),
      pluginContext(plugin.id, config.config, c.var.deps, c.env.CACHE),
    );
    return c.json(document);
  });

  return routes;
}
