# @consentedge/plugin-api

The extension interfaces of consentedge. A plugin is TypeScript that is compiled into the core
Worker: Workers cannot load code at runtime, so the set of plugins is fixed when core is built.
This package has the interfaces, the registry and the build-time registration. It is versioned
on its own (`PLUGIN_API_VERSION`, currently `0`: unstable), apart from the protocol.

```ts
import { definePlugin, PLUGIN_API_VERSION } from "@consentedge/plugin-api";
import * as v from "valibot";

export default definePlugin({
  apiVersion: PLUGIN_API_VERSION,
  kind: "notifier",
  id: "mail",
  title: "Mail",
  configSchema: v.strictObject({ from: v.pipe(v.string(), v.email()) }),
  async notify(notification, context) {
    // context.config.from is typed from the schema
  },
});
```

## Extension points

| Kind              | Interface         | Runs                  | Contract                                                                 |
| ----------------- | ----------------- | --------------------- | ------------------------------------------------------------------------ |
| `storage`         | `StorageAdapter`  | in core               | `open(bindings, config)` returns core's `Store`; optional `migrate`      |
| `detection`       | `DetectionSource` | in core               | `collect(context)` returns `Detection[]`                                 |
| `notifier`        | `Notifier`        | in core, by the queue | `notify(notification, context)`; throwing means "retry"                  |
| `consent-sync`    | `ConsentSync`     | in core, by the queue | `sync(change, context)`; optional `declarations(config)`                 |
| `evidence-export` | `EvidenceExport`  | in core               | `export(source, context)` returns an `EvidenceDocument` for a framework  |
| `dashboard-panel` | `DashboardPanel`  | admin dashboard       | `render(source, context)` returns `PanelBlock[]`: tables, status, a form |

Every plugin has `apiVersion`, `kind`, `id`, `title` and `configSchema`, a Valibot schema that is
the configuration hook: core validates a plugin's configuration with it, the plugin's functions
get the parsed value as `context.config`, and `registry.configJsonSchema(id)` turns it into JSON
Schema for the dashboard's settings form. Secrets are not configuration.

Plugins get scoped facades, never raw bindings (`src/facade.ts`): `PluginContext` has the parsed
configuration, a clock, outbound `fetch` and a cache of the plugin's own; `FactsFacade` gives
evidence exports and panels counts and checks about the deployment, no records: apps, policy
versions, the log and the archive, open and overdue requests, open deletion tasks, and the
records that wait for delivery. Notifications and grant changes carry identifiers only. A
notifier is told about policy versions (`policy.pending`, `policy.in_force`), requests
(`request.created`, `request.overdue`) and new deletion tasks (`deletion_tasks.created`, with
their number and no party).

`StorageAdapter<Store, Bindings, Config>` takes the store interface as a type parameter. The
contract is the `Store` interface that core exports from `workers/core/src/store/`; it is not
copied here, so that there is one definition. Core narrows the type where it registers adapters.

## Registry

`createRegistry(plugins)` checks each plugin (API version, kind, ID, configuration schema, no
duplicate IDs; a violation throws `PluginError`) and returns `all`, `ofKind(kind)`, `get(id)`,
`configure(id, config)` and `configJsonSchema(id)`. `configure` reports issues as path and
message, without the offending value.

## Build-time registration

The build variable `CONSENTEDGE_PLUGINS` lists module specifiers (package names or relative
paths), separated by commas or whitespace. `parsePluginList` validates the list and
`renderPluginModule` returns the source of a module that imports each and exports `plugins`, the
flat list of their default exports. Core's `scripts/generate-plugins.mjs` writes that module to
`workers/core/src/plugins/plugins.generated.ts` during the deploy step. Anything that is not a
package name or a relative path is refused, because the specifier ends up in source code.

## Commands

```sh
pnpm --filter @consentedge/plugin-api typecheck
pnpm --filter @consentedge/plugin-api test    # Vitest in Node
```

## State

Core calls evidence exports and notifiers (through its queue) and stores plugin configuration. The other kinds are interfaces
only: nothing calls a storage adapter, detection source, consent sync or dashboard
panel yet, and `Notification`, `GrantChange`, `Detection` and the panel blocks may still change
when their first caller is written.
