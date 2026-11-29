/**
 * The types of processors: what a definition must look like for a manifest, and what a call
 * accepts and returns. The compile-time purpose check lives here.
 */
import type { Labelled } from "./labelled.ts";
import type { DeclarationOf, LoweringIn, LoweringTarget, ManifestShape } from "./manifest-types.ts";

/** A declared weaker output label. The compiler cannot verify the claim; the manifest lists it. */
export interface Lowers<To extends string = string> {
  /** The lowering target the manifest lists for this processor. */
  readonly to: To;
  /** Why the output is weaker than the input. Shown in audit output. */
  readonly reason: string;
}

/** What `lowers` is typed as for a processor the manifest does not list under `lowering`. */
export interface NotListedAsLoweringInManifest<Id extends string> {
  readonly processorMissingFromManifestLowering: Id;
}

/** The second argument of `run` for a processor that declares a sink. */
export interface SinkContext {
  /**
   * `fetch` to the declared recipient. Throws a `FlowError` for any host the recipient does not
   * list.
   */
  readonly fetch: typeof fetch;
}

/** What `ctx.fetch` is for a processor that declares no sink. It cannot be called. */
export interface ProcessorDeclaresNoSink {
  readonly declareASinkToUseFetch: never;
}

/** The second argument of `run` for a processor without a sink: there is no way out. */
export interface NoSinkContext {
  readonly fetch: ProcessorDeclaresNoSink;
}

/** The second argument of `run`. */
export type ProcessorContext<Sink> = [Sink] extends [never] ? NoSinkContext : SinkContext;

/**
 * A processor definition, checked against manifest `M`:
 *
 * - `purpose` is one of the manifest's purposes;
 * - every `input` names a data item that purpose declares;
 * - `sink` is a recipient that purpose declares;
 * - `lowers` is allowed only for an `id` the manifest lists under `lowering`.
 *
 * `In` is taken from the annotation of `run`'s first parameter.
 *
 * The member types are written out instead of using the aliases of `manifest-types.ts`
 * (`ItemsOf`, `RecipientsOf`, `PurposeIn`): the compiler prints an alias with its arguments, and
 * the first argument is the whole manifest.
 */
export interface ProcessorSpec<
  M extends ManifestShape,
  Id extends string,
  Pur extends M["purposes"][number]["id"],
  In,
  Out,
  Sink extends string,
> {
  /** The processor's ID. Appears in lineage and, for lowering processors, in the manifest. */
  readonly id: Id;
  /** The one purpose this processor works for. */
  readonly purpose: Pur;
  /** For each input, the data item it carries. */
  readonly input: { readonly [K in keyof In]: keyof DeclarationOf<M, Pur>["data"] & string };
  /**
   * The data item the output is. Added to the categories the output inherits from its inputs;
   * needed before the output can be written to a store that holds this item.
   */
  readonly output?: keyof DeclarationOf<M, Pur>["data"] & string;
  /** The recipient `ctx.fetch` may reach. Without it the processor has no `fetch`. */
  readonly sink?: Sink extends DeclarationOf<M, Pur>["recipients"][number]
    ? Sink
    : DeclarationOf<M, Pur>["recipients"][number];
  /** A weaker output label. */
  readonly lowers?: Id extends LoweringIn<M>
    ? Lowers<LoweringTarget<M, Id>>
    : NotListedAsLoweringInManifest<Id>;
  /** The body. Receives raw values: this is the trust boundary. */
  readonly run: (input: In, ctx: ProcessorContext<Sink>) => Out | Promise<Out>;
}

/** A defined processor. Run it with `flow.run(processor, inputs)`. */
export interface Processor<In, Pur extends string, Out> {
  /** The processor's ID. */
  readonly id: string;
  /** The purpose it works for. */
  readonly purpose: Pur;
  /** For each input, the data item it carries. */
  readonly input: Readonly<Record<string, string>>;
  /** The data item the output is, if declared. */
  readonly output: string | undefined;
  /** The declared recipient, if any. */
  readonly sink: string | undefined;
  /** The declared lowering, if any. */
  readonly lowers: Lowers | undefined;
  /** The body. */
  readonly run: (input: In, ctx: SinkContext) => Out | Promise<Out>;
}

/**
 * What one input accepts: a labelled value usable for the processor's purpose, or, for an input
 * that is a list, a list of such values (one record each; unentitled records are left out).
 */
export type Accepts<T, Pur extends string> =
  | Labelled<T, Pur>
  | (T extends readonly (infer E)[] ? readonly Labelled<E, Pur>[] : never);

/** The inputs a call must pass: every one usable for `Pur`. */
export type Inputs<In, Pur extends string> = { readonly [K in keyof In]: Accepts<In[K], Pur> };

type PurposesOfInput<A> =
  A extends Labelled<unknown, infer P>
    ? P
    : A extends readonly Labelled<unknown, infer P>[]
      ? P
      : never;

/**
 * The purposes common to all inputs `A`: the type-level half of the join rule. An output can be
 * used only for what every input could be used for.
 */
export type CommonPurposes<A> = {
  [K in keyof A]: (purposes: PurposesOfInput<A[K]>) => void;
}[keyof A] extends (purposes: infer P extends string) => void
  ? P
  : never;
