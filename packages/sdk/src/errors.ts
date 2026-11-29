/**
 * Errors the SDK throws. Messages name identifiers only (purposes, stores, data items); they never
 * contain personal data.
 */
import type { EntitlementReason } from "@consentedge/schema";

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
