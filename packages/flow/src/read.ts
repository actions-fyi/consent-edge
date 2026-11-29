/**
 * `@consentedge/flow/read`: the read-only part. Labels, labelled values, the envelope format and
 * the sources; no processors and no sinks except the log.
 */
export { FlowError, FLOW_ERROR_CODES, type FlowErrorCode } from "./errors.ts";
export {
  DEFAULT_COHORT_THRESHOLD,
  isCohort,
  join,
  listedSubjects,
  stricterClass,
  stricterOwner,
  type Cohort,
  type Label,
} from "./label.ts";
export {
  isLabelled,
  Labelled,
  REDACTED,
  type AnyLabelled,
  type PurposesOf,
  type ValueOf,
} from "./labelled.ts";
export { ENVELOPE_VERSION, EnvelopeSchema, LabelSchema, type Envelope } from "./envelope.ts";
export { logLine, type LogValue } from "./log.ts";
export type * from "./manifest-types.ts";
export {
  defineReader,
  Reader,
  ReaderDefinition,
  SourceDefinitions,
  type FlowConfig,
} from "./reader.ts";
export {
  field,
  numeric,
  text,
  type Body,
  type BodySource,
  type Column,
  type Columns,
  type D1Store,
  type EnvelopeStore,
  type ExternalSource,
  type Field,
  type Fields,
  type KvStore,
  type QueueStore,
  type Row,
} from "./stores.ts";
