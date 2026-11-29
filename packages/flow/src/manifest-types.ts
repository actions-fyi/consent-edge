/**
 * Type-level queries over a manifest written as a constant.
 *
 * The manifest's shape comes from `@consentedge/schema`; nothing is redeclared here. A manifest
 * passed with `as const` (or to a `const` type parameter) keeps its literal purpose IDs, data
 * items, recipients and store IDs, and these types read them back out.
 */
import type { ManifestInput } from "@consentedge/schema";

/** `T` with every array and object readonly, all the way down. */
export type DeepReadonly<T> = T extends readonly (infer E)[]
  ? readonly DeepReadonly<E>[]
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;

/** What a manifest constant must look like: the schema's manifest, readonly. */
export type ManifestShape = DeepReadonly<ManifestInput>;

/** The declarations of manifest `M`, as a union. */
export type Declaration<M extends ManifestShape> = M["purposes"][number];

/** The purpose IDs of manifest `M`, as a union of string literals. */
export type PurposeIn<M extends ManifestShape> = Declaration<M>["id"];

/** The declaration of purpose `P` in manifest `M`. */
export type DeclarationOf<M extends ManifestShape, P extends string> = Extract<
  Declaration<M>,
  { readonly id: P }
>;

/** The data items purpose `P` declares any operation on. */
export type ItemsOf<M extends ManifestShape, P extends string> = keyof DeclarationOf<M, P>["data"] &
  string;

/** The recipients purpose `P` declares. */
export type RecipientsOf<M extends ManifestShape, P extends string> = DeclarationOf<
  M,
  P
>["recipients"][number];

/** The purposes that declare the operation `collect` on data item `I`. */
export type CollectingPurposes<M extends ManifestShape, I extends string> =
  Declaration<M> extends infer D
    ? D extends { readonly id: infer Id extends string; readonly data: infer Data }
      ? I extends keyof Data
        ? "collect" extends Data[I][keyof Data[I] & number]
          ? Id
          : never
        : never
      : never
    : never;

/** The store IDs of manifest `M`. */
export type StoreIn<M extends ManifestShape> = M["stores"][number]["id"];

/** The declaration of store `S` in manifest `M`. */
export type StoreOf<M extends ManifestShape, S extends string> = Extract<
  M["stores"][number],
  { readonly id: S }
>;

/** The data items store `S` holds. */
export type StoreItems<M extends ManifestShape, S extends string> = keyof StoreOf<M, S>["items"] &
  string;

/** The purposes store `S` names for data item `I`. */
export type StoreItemPurposes<
  M extends ManifestShape,
  S extends string,
  I extends string,
> = StoreOf<M, S>["items"] extends infer Items
  ? I extends keyof Items
    ? Items[I][keyof Items[I] & number] & string
    : never
  : never;

/** Every purpose store `S` names, for any of its items. */
export type StorePurposes<M extends ManifestShape, S extends string> = StoreItemPurposes<
  M,
  S,
  StoreItems<M, S>
>;

/** Every recipient any purpose of manifest `M` declares. */
export type RecipientIn<M extends ManifestShape> = Declaration<M>["recipients"][number];

/** The IDs of the lowering processors manifest `M` lists. */
export type LoweringIn<M extends ManifestShape> = M["lowering"][number]["processor"];

/** The `to` that manifest `M` lists for lowering processor `Id`. */
export type LoweringTarget<M extends ManifestShape, Id extends string> = Extract<
  M["lowering"][number],
  { readonly processor: Id }
>["to"];
