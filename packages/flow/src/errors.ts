/**
 * Errors the flow framework raises at runtime. Every one of them means "this flow is not
 * allowed", never "try again": callers should not retry on a {@link FlowError}.
 */

/** Machine-readable reasons a flow is refused. */
export const FLOW_ERROR_CODES = [
  /** A value's label does not permit the purpose it is being used for. */
  "purpose_not_permitted",
  /** A processor input does not carry the data item the processor declares. */
  "item_not_carried",
  /** A cohort-labelled personal value reached a place that needs to check each subject. */
  "cohort_not_checkable",
  /** An outbound request went to a host that the declared recipient does not list. */
  "recipient_not_declared",
  /** A response would have carried data of somebody other than the requesting subject. */
  "not_own_data",
  /** Data arrived without an envelope, or with one that does not validate. */
  "envelope_invalid",
  /** A label is too large for the place it has to be stored in. */
  "label_too_large",
  /** A definition does not match the manifest, or a binding is missing. */
  "definition_invalid",
  /** A request body does not match the route's declared inputs. */
  "input_invalid",
  /** Something that is not a labelled value was passed where one is required. */
  "not_labelled",
] as const;
/** One of {@link FLOW_ERROR_CODES}. */
export type FlowErrorCode = (typeof FLOW_ERROR_CODES)[number];

/**
 * A refused flow. The message names identifiers (purposes, stores, processors) only, never
 * values, so it is safe to log.
 */
export class FlowError extends Error {
  /** Why the flow was refused. */
  readonly code: FlowErrorCode;

  constructor(code: FlowErrorCode, message: string) {
    super(message);
    this.name = "FlowError";
    this.code = code;
  }
}
