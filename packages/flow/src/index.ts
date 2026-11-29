/**
 * `@consentedge/flow`: prototype of the flow framework. Labelled sources, processors with a
 * declared purpose, and sinks, for a Worker whose manifest is a constant.
 *
 * The raw value of a labelled value can be reached only inside a processor's `run`. The functions
 * that take a value in and out of its label (`seal`, `reveal`, `wrap`, `unwrap`) are deliberately
 * not exported from here.
 */
export * from "./read.ts";
export { defineFlow, Flow, FlowDefinition, type Insert } from "./flow.ts";
export { memoryLineage, type LineageRecord, type LineageRecorder } from "./lineage.ts";
export type { Entitled, RuntimeOptions } from "./runtime.ts";
export type {
  Accepts,
  CommonPurposes,
  Inputs,
  Lowers,
  NoSinkContext,
  NotListedAsLoweringInManifest,
  Processor,
  ProcessorContext,
  ProcessorDeclaresNoSink,
  ProcessorSpec,
  SinkContext,
} from "./processor-types.ts";
