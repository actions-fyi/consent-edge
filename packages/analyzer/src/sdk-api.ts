/**
 * The SDK's API as the analyzer reads it from source code: which named imports of
 * `@consentedge/sdk` are declaration markers, inputs, steps that keep labels, outputs and store
 * definitions. It mirrors the section "What the analyzer relies on" of the SDK's README;
 * `test/sdk-api.test.ts` fails when a name here is not an export of the SDK.
 */
import type { GraphNode } from "@consentedge/schema";

/** The module the SDK's API is imported from. */
export const SDK_MODULE = "@consentedge/sdk";

/** The module whose `Hono` class makes a router. */
export const ROUTER_MODULE = "hono";

/** The name of the module the CLI emits (the SDK's `BUILD_FILE_NAME`). */
export const BUILD_FILE_NAME = "consentedge.build.ts";

/** The source of an input node. */
export type InputSource = Extract<GraphNode, { kind: "input" }>["source"];

/**
 * The request inputs: the first argument is the declaration ID. `named` says whether the second
 * argument names the field.
 */
export const SDK_INPUTS = {
  readBody: { source: "body", named: false },
  readQuery: { source: "query", named: true },
  readHeader: { source: "headers", named: true },
  readCookie: { source: "cookies", named: true },
  readParam: { source: "params", named: true },
} as const satisfies Record<string, { source: InputSource; named: boolean }>;

/** The functions that define a store. */
export const SDK_STORES = ["table", "kv", "r2", "queue"] as const;
/** The kind of a store. */
export type StoreKind = (typeof SDK_STORES)[number];

/** The column helpers of `table`; their first argument is the column's declaration. */
export const SDK_COLUMNS = ["text", "integer", "real"] as const;

/** The other calls the analyzer gives a meaning. */
export const SDK_CALLS = [
  "declaration",
  "combine",
  "field",
  "open",
  "label",
  "respond",
  "outbound",
  "asParty",
  "withConsentedge",
  "currentParty",
] as const;

/** Calls that are no data paths: their arguments are looked at, their result is plain. */
export const SDK_PLAIN = [
  "consentTo",
  "consentToFeature",
  "userConsentTo",
  "userConsentToFeature",
  "withdraw",
  "identify",
  "portalUrl",
  "holdingsOf",
  "userGuidance",
  "maintain",
  "log",
  "respondRefused",
  "isRefused",
  "isLabelled",
] as const;

/** Every SDK export the analyzer knows by name. */
export const SDK_NAMES: readonly string[] = [
  ...Object.keys(SDK_INPUTS),
  ...SDK_STORES,
  ...SDK_COLUMNS,
  ...SDK_CALLS,
  ...SDK_PLAIN,
];

/** Methods of a store that read: an input. */
export const STORE_READS: Readonly<Record<StoreKind, readonly string[]>> = {
  table: ["select", "first"],
  kv: ["get"],
  r2: ["get"],
  queue: ["receive"],
};

/** Methods of a store that write: an output. */
export const STORE_WRITES: Readonly<Record<StoreKind, readonly string[]>> = {
  table: ["insert", "update"],
  kv: ["put"],
  r2: ["put"],
  queue: ["send"],
};

/** The route methods of a router, and the protocol method each registers. */
export const ROUTER_METHODS: Readonly<Record<string, string>> = {
  get: "GET",
  head: "HEAD",
  post: "POST",
  put: "PUT",
  patch: "PATCH",
  delete: "DELETE",
  options: "OPTIONS",
  all: "ALL",
};
