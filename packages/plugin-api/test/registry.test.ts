import { expect, test } from "vitest";
import * as v from "valibot";
import {
  createRegistry,
  definePlugin,
  PLUGIN_API_VERSION,
  PluginError,
  type EvidenceExport,
  type Notifier,
  type Plugin,
  type StorageAdapter,
} from "../src/index.ts";

const notifier = definePlugin({
  apiVersion: PLUGIN_API_VERSION,
  kind: "notifier",
  id: "mail",
  title: "Mail",
  configSchema: v.strictObject({
    from: v.pipe(v.string(), v.email()),
    retries: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)), 3),
  }),
  async notify(_notification, context) {
    // The configuration is typed from the schema.
    const from: string = context.config.from;
    await context.cache.put("last", from, 60);
  },
} satisfies Notifier<{ from: string; retries: number }>);

const evidence: EvidenceExport<Record<string, never>> = {
  apiVersion: PLUGIN_API_VERSION,
  kind: "evidence-export",
  id: "iso",
  title: "ISO",
  framework: "iso-27701",
  configSchema: v.strictObject({}),
  async export(source, context) {
    const facts = await source.facts();
    return {
      framework: "iso-27701",
      title: "ISO",
      generatedAt: new Date(context.now()).toISOString(),
      items: [
        {
          id: "1",
          title: "Apps",
          mechanisms: [],
          evidence: [{ label: "apps", value: facts.apps }],
        },
      ],
    };
  },
};

test("the registry lists plugins, by ID and by kind", () => {
  const registry = createRegistry([notifier, evidence]);
  expect(registry.all.map((plugin) => plugin.id)).toEqual(["mail", "iso"]);
  expect(registry.get("iso")).toBe(evidence);
  expect(registry.get("nope")).toBeUndefined();
  expect(registry.ofKind("notifier")).toEqual([notifier]);
  expect(registry.ofKind("evidence-export")[0]?.framework).toBe("iso-27701");
  expect(registry.ofKind("storage")).toEqual([]);
});

test("the configuration hook parses, applies defaults and reports issues without values", () => {
  const registry = createRegistry([notifier]);
  expect(registry.configure("mail", { from: "a@example.org" })).toEqual({
    ok: true,
    config: { from: "a@example.org", retries: 3 },
  });
  const bad = registry.configure("mail", { from: "secret-not-an-address", extra: 1 });
  expect(bad.ok).toBe(false);
  if (!bad.ok) {
    expect(bad.issues.map((issue) => issue.path)).toContain("from");
    expect(JSON.stringify(bad.issues)).not.toContain("secret-not-an-address");
  }
  expect(() => registry.configure("nope", {})).toThrow(PluginError);
});

test("the configuration schema is available as JSON Schema for the settings form", () => {
  const registry = createRegistry([notifier]);
  const schema = registry.configJsonSchema("mail");
  expect(schema).toMatchObject({
    type: "object",
    properties: { from: { type: "string" } },
    required: ["from"],
  });
});

test("a plugin for another API version, of an unknown kind or with a bad or repeated ID is refused", () => {
  expect(() => createRegistry([{ ...notifier, apiVersion: 1 } as unknown as Plugin])).toThrow(
    /plugin API 1/,
  );
  expect(() => createRegistry([{ ...notifier, kind: "banner" } as unknown as Plugin])).toThrow(
    /unknown kind/,
  );
  expect(() => createRegistry([{ ...notifier, id: "Mail Plugin" }])).toThrow(/malformed/);
  expect(() => createRegistry([notifier, { ...evidence, id: "mail" }])).toThrow(/twice/);
  expect(() =>
    createRegistry([{ ...notifier, configSchema: undefined } as unknown as Plugin]),
  ).toThrow(/configuration schema/);
});

test("a storage adapter is typed by the store interface and bindings core supplies", () => {
  interface Store {
    ping(): Promise<boolean>;
  }
  const adapter: StorageAdapter<Store, { url: string }, { pool: number }> = {
    apiVersion: PLUGIN_API_VERSION,
    kind: "storage",
    id: "memory",
    title: "Memory",
    configSchema: v.object({ pool: v.number() }),
    open: (bindings, config) => ({ ping: async () => bindings.url !== "" && config.pool > 0 }),
  };
  const registry = createRegistry([adapter as StorageAdapter]);
  expect(registry.ofKind("storage")).toHaveLength(1);
});
