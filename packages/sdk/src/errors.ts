/**
 * Errors the SDK throws. A refusal for lack of consent is not an error: it is a `Refused` value.
 */

/** Base class of the SDK's errors. */
export class ConsentedgeError extends Error {
  override name = "ConsentedgeError";
}

/** The options or the build cannot be used. */
export class ConfigurationError extends ConsentedgeError {
  override name = "ConfigurationError";
}

/** An SDK function was called outside the handlers that `withConsentedge` wraps. */
export class ScopeError extends ConsentedgeError {
  override name = "ScopeError";
}

/** What a label violation is. */
export type LabelViolation =
  /** Something that needs a declaration was done outside declaration code. */
  | "outside_declaration"
  /** A value carries a label outside the reach of the declaration that uses it. */
  | "outside_reach"
  /** An outbound request goes to a host the declaration does not list. */
  | "undeclared_host"
  /** A store was used that the instance does not know. */
  | "unregistered_store"
  /** A stored value does not carry the labels its store declares. */
  | "invalid_envelope";

/**
 * The code tried to use labelled data where its labels do not allow it. This is a fault of the
 * program, not of the user: the types and the static analysis report the same wiring earlier.
 * The message names declarations and stores, never a value.
 */
export class LabelError extends ConsentedgeError {
  override name = "LabelError";
  readonly violation: LabelViolation;
  /** The declarations concerned, sorted. */
  readonly declarations: readonly string[];
  constructor(violation: LabelViolation, message: string, declarations: readonly string[] = []) {
    super(message);
    this.violation = violation;
    this.declarations = declarations.toSorted();
  }
}

/** A request input does not have the shape the handler asked for. Maps to status 400. */
export class InputError extends ConsentedgeError {
  override name = "InputError";
  /** Where the input was wrong: paths and expectations, never the value received. */
  readonly issues: readonly { path: string; message: string }[];
  constructor(issues: readonly { path: string; message: string }[]) {
    super("The request input is not valid");
    this.issues = issues;
  }
}

/** Core could not be reached. Only background work sees this. */
export class CoreUnreachableError extends ConsentedgeError {
  override name = "CoreUnreachableError";
}

/** Core answered with an error or with something that does not follow the protocol. */
export class CoreResponseError extends ConsentedgeError {
  override name = "CoreResponseError";
  readonly status: number;
  /** The problem code of core's answer, if it had one. */
  readonly code: string | undefined;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Core refused an event the app recorded. Reported through `onError`. */
export class EventRefusedError extends ConsentedgeError {
  override name = "EventRefusedError";
  readonly event: string;
  readonly reason: string;
  /** Whether the event is offered again later. */
  readonly retried: boolean;
  constructor(event: string, reason: string, retried: boolean) {
    super(`Core refused an event: ${reason}`);
    this.event = event;
    this.reason = reason;
    this.retried = retried;
  }
}

/** The app tried to record something the record rules do not allow (protocol §7). */
export class RecordRefusedError extends ConsentedgeError {
  override name = "RecordRefusedError";
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}
