/**
 * What the framework needs at runtime, per request: the bindings, the entitlement hook and the
 * lineage recorder. Sources, sinks and the processor runner receive this; application code does
 * not.
 */
import type { PurposeId, SubjectId } from "@consentedge/schema";
import { FlowError } from "./errors.ts";
import type { LineageRecorder } from "./lineage.ts";
import type { ManifestIndex } from "./manifest-index.ts";

/**
 * The entitlement decision for one subject and purpose (protocol section 8). The framework does
 * not compute it: the app injects its own, normally backed by its local grant state.
 */
export type Entitled = (subject: SubjectId, purpose: PurposeId) => boolean | Promise<boolean>;

/** What an app supplies when it opens the facade for a request or a queue batch. */
export interface RuntimeOptions {
  /** The entitlement hook. */
  readonly entitled: Entitled;
  /** Receives lineage records. Default: discard. */
  readonly record?: LineageRecorder;
  /** The `fetch` used for outbound requests. Default: the global one. */
  readonly fetch?: typeof fetch;
}

/** Per-request state shared by sources, sinks and the processor runner. */
export interface Runtime {
  /** The Worker's `env`. Only the framework reads bindings from it. */
  readonly env: object;
  /** The manifest, indexed. */
  readonly index: ManifestIndex;
  /** Hosts each recipient may be reached at. */
  readonly recipients: Readonly<Record<string, readonly string[]>>;
  /** Subjects above which a label collapses into a cohort. */
  readonly cohortThreshold: number;
  /** The entitlement hook, memoised for this runtime. */
  readonly entitled: (subject: SubjectId, purpose: PurposeId) => Promise<boolean>;
  /** The lineage recorder. */
  readonly record: LineageRecorder;
  /** The outbound `fetch`. */
  readonly fetch: typeof fetch;
}

/** Wraps the entitlement hook so each (subject, purpose) pair is asked once per runtime. */
export function memoiseEntitled(entitled: Entitled): Runtime["entitled"] {
  const decisions = new Map<string, Promise<boolean>>();
  return (subject, purpose) => {
    const key = `${purpose}\n${subject}`;
    let decision = decisions.get(key);
    if (decision === undefined) {
      decision = Promise.resolve(entitled(subject, purpose));
      decisions.set(key, decision);
    }
    return decision;
  };
}

/** The binding called `name`, or a {@link FlowError} if the Worker has none of that name. */
export function binding<T>(runtime: Runtime, name: string): T {
  const value = (runtime.env as Record<string, unknown>)[name];
  if (value === undefined || value === null) {
    throw new FlowError("definition_invalid", `No binding named ${name}`);
  }
  return value as T;
}
