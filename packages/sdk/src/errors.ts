/**
 * Errors the SDK throws. Messages name identifiers only (purposes, stores, data items); they never
 * contain personal data.
 */
import type { EntitlementReason, RecordRefusal } from "@consentedge/schema";

/** Base class of every error this package throws itself. */
export class ConsentedgeError extends Error {
  override name = "ConsentedgeError";
}

/** The SDK was configured or called with a value it cannot use. */
export class ConfigurationError extends ConsentedgeError {
  override name = "ConfigurationError";
}

/** Core could not be reached: the request failed before any response arrived. */
export class CoreUnreachableError extends ConsentedgeError {
  override name = "CoreUnreachableError";
}

/** Core answered with an error status, or with a body that does not follow the protocol. */
export class CoreResponseError extends ConsentedgeError {
  override name = "CoreResponseError";
  /** HTTP status of the response. */
  readonly status: number;
  /** The problem code of the response (`urn:consentedge:problem:<code>`), if it carried one. */
  readonly code: string | undefined;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** An event could not be recorded because it would not be a valid protocol event. */
export class InvalidEventError extends ConsentedgeError {
  override name = "InvalidEventError";
}

/** Why the SDK refuses to record a well-formed event. */
export type RecordRefusalCode =
  | RecordRefusal
  /** A consent within the skew window after a withdrawal would be set aside (protocol §6). */
  | "withdrawn_recently"
  /** The deployment has the purpose switched off (protocol §8). */
  | "purpose_disabled";

/**
 * An event must not be recorded although it is well-formed: somebody else's consent for a person,
 * an event type that does not fit the purpose's instrument, an acceptance of a notice, a consent
 * to a purpose the deployment has switched off, or a consent so soon after a withdrawal that it
 * would not count.
 */
export class RecordRefusedError extends InvalidEventError {
  override name = "RecordRefusedError";
  /** Why. */
  readonly code: RecordRefusalCode;
  /** For `withdrawn_recently`: from when on a consent counts again. */
  readonly retryAt: string | undefined;

  constructor(code: RecordRefusalCode, message: string, retryAt?: string) {
    super(message);
    this.code = code;
    this.retryAt = retryAt;
  }
}

/**
 * Core refused an event the app recorded. Reported through `onError`. A refused consent no
 * longer counts in the app; a refused withdrawal or objection keeps counting.
 */
export class EventRefusedError extends ConsentedgeError {
  override name = "EventRefusedError";
  /** ID of the event. */
  readonly event: string;
  /** Type of the event. */
  readonly type: string;
  /** Core's reason. */
  readonly reason: string;
  /** Whether the event is offered again later (`false`: refused for good). */
  readonly retried: boolean;

  constructor(event: string, type: string, reason: string, retried: boolean) {
    super(`Core refused a ${type} event: ${reason}`);
    this.event = event;
    this.type = type;
    this.reason = reason;
    this.retried = retried;
  }
}

/**
 * The declarations name something the app has registered no callback for, so the SDK cannot do
 * what the declaration promises (erase a store, delete after a withdrawal, enforce a retention).
 * Reported through `onError`; an erasure request fails with it.
 */
export class MissingCallbackError extends ConsentedgeError {
  override name = "MissingCallbackError";
  /** Which callback is missing. */
  readonly callback: "erase" | "deletion" | "retention";
  /** The stores or purposes without one. Identifiers only. */
  readonly names: readonly string[];

  constructor(callback: "erase" | "deletion" | "retention", names: readonly string[]) {
    super(`No ${callback} callback is registered for ${names.join(", ")}`);
    this.callback = callback;
    this.names = names;
  }
}

/** A purpose or document is not known to the app's published or compiled-in declarations. */
export class UnknownDeclarationError extends ConsentedgeError {
  override name = "UnknownDeclarationError";
}

/** Why the SDK decided that a purpose is off: a protocol reason, or the reconciliation limit. */
export type DecisionReason = EntitlementReason | "reconciliation_overdue";

/** Thrown by `require` when a purpose or feature is not entitled. */
export class NotEntitledError extends ConsentedgeError {
  override name = "NotEntitledError";
  /** The purpose that is off. */
  readonly purpose: string;
  /** Why it is off. */
  readonly reason: DecisionReason;

  constructor(purpose: string, reason: DecisionReason) {
    super(`Not entitled to ${purpose}: ${reason}`);
    this.purpose = purpose;
    this.reason = reason;
  }
}

/** Why a checked store refused a data item. */
export type StorageRefusalReason = "store_undeclared" | "item_undeclared" | "not_entitled";

/** One refused data item of a checked write. */
export interface StorageRefusal {
  /** The data item, or the store ID when the store itself is not declared. */
  item: string;
  reason: StorageRefusalReason;
}

/** Thrown by a checked store when a write names a data item that may not be stored. */
export class StorageRefusedError extends ConsentedgeError {
  override name = "StorageRefusedError";
  /** The store the write was for. */
  readonly store: string;
  /** Every refused item, with the reason. */
  readonly refusals: readonly StorageRefusal[];

  constructor(store: string, refusals: readonly StorageRefusal[]) {
    super(
      `Write to ${store} refused: ${refusals.map((r) => `${r.item} (${r.reason})`).join(", ")}`,
    );
    this.store = store;
    this.refusals = refusals;
  }
}
