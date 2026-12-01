/**
 * The build module and the types taken from it.
 *
 * The CLI's `build` step emits one module, {@link BUILD_FILE_NAME}, from the app's `PRIVACY.md`
 * and its data-path graph. The module exports `build`, an `as const` value of the shape
 * {@link Build}, and registers its type with the SDK:
 *
 * ```ts
 * export const build = { v: 0, app: "example", declarations: [...], privacy: "...", routes: {...} } as const;
 *
 * declare module "@consentedge/sdk" {
 *   interface Register {
 *     build: typeof build;
 *   }
 * }
 * ```
 *
 * From then on every declaration ID in the app's code is checked against the build
 * (`DeclarationIdOf<typeof build>`, protocol §13).
 */
import type {
  DataOwner,
  DeclarationIdOf,
  DeletionRule,
  PROTOCOL_VERSION,
} from "@consentedge/schema";

/** The name of the module the CLI emits, beside the app's `PRIVACY.md`. */
export const BUILD_FILE_NAME = "consentedge.build.ts";

/** A declaration as the build module holds it: a declaration snapshot (protocol §3), read-only. */
export interface BuildDeclaration {
  readonly id: string;
  readonly revision: number;
  readonly optional: boolean;
  readonly owner: DataOwner;
  readonly category: string;
  readonly jurisdiction: readonly string[];
  readonly dependsOn: readonly string[];
  readonly data: Readonly<Record<string, readonly string[]>>;
  readonly recipients: readonly string[];
  readonly hosts: readonly string[];
  readonly scripts: readonly string[];
  readonly retention?: string;
  readonly cookies: readonly string[];
  readonly storage: readonly string[];
  /** The paths of the site on which the declaration is active; empty for the whole site. */
  readonly zones: readonly string[];
  /** How deletion happens where the SDK cannot delete itself (protocol §3, "Deletion"). */
  readonly deletion: readonly DeletionRule[];
  readonly block: string;
}

/** One route of the build's route map (protocol §13), read-only. */
export interface BuildRoute {
  readonly kind: "api" | "page";
  readonly method: string;
  readonly path: string;
  readonly inputs: readonly {
    readonly id: string;
    readonly source: string;
    readonly name?: string;
    readonly declarations: readonly string[];
  }[];
  readonly declarations: readonly string[];
}

/**
 * The shape of the `build` export of {@link BUILD_FILE_NAME}.
 *
 * - `declarations`: the snapshot of every declaration of the app's `PRIVACY.md`, sorted by ID.
 * - `privacy`: the `PRIVACY.md` as it is in the repository. The SDK serves it unchanged.
 * - `routes`: the route map (protocol §13). The SDK serves it unchanged.
 */
export interface Build {
  readonly v: typeof PROTOCOL_VERSION;
  readonly app: string;
  readonly declarations: readonly BuildDeclaration[];
  readonly privacy: string;
  readonly routes: {
    readonly v: typeof PROTOCOL_VERSION;
    readonly app: string;
    readonly graph: string;
    readonly routes: readonly BuildRoute[];
  };
}

/**
 * Where an app registers the type of its build, and optionally of its features, by module
 * augmentation. The build module the CLI emits does the first.
 */
// oxlint-disable-next-line typescript/no-empty-object-type -- filled by module augmentation
export interface Register {}

/** The registered build, or {@link Build} when none is registered. */
export type RegisteredBuild = Register extends { build: infer B extends Build } ? B : Build;

/**
 * A declaration ID of the registered build (protocol §13, "Declaration IDs as a type"). Without
 * a registered build it is `string`.
 */
export type DeclarationId = DeclarationIdOf<RegisteredBuild>;

/** The features an app names: each a list of the declarations it needs. */
export type Features = Readonly<Record<string, readonly DeclarationId[]>>;

/** A feature name of the registered features, or `string` when none are registered. */
export type FeatureId = Register extends { features: infer F } ? keyof F & string : string;

type DeclarationOf<Id extends string> = Extract<
  RegisteredBuild["declarations"][number],
  { readonly id: Id }
>;

/** The declarations `Id` depends on directly. */
export type DependsOn<Id extends string> = DeclarationOf<Id>["dependsOn"][number];

/**
 * The reach of a declaration: itself and every declaration it depends on, directly or through
 * others. Data labelled with declarations inside the reach of `Id` may be used by `Id`: opened in
 * its code and written to its stores.
 */
export type Reach<Id extends string, Seen extends string = never> = Id extends Seen
  ? never
  : Id | Reach<DependsOn<Id>, Seen | Id>;
