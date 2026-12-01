/**
 * The scope of one request (or of one queue message, or of one background run): the instance,
 * the party, and what the request has processed so far.
 *
 * The scope travels in an `AsyncLocalStorage`, not in a parameter. A decorator on a class member
 * cannot add a parameter to the member, and the party is set once per request, not passed to
 * every call. Workers provide `node:async_hooks` under the `nodejs_compat` (or `nodejs_als`)
 * compatibility flag.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type {
  AuthorityScope,
  ConsentTokenClaims,
  EntitlementDecision,
  Jurisdiction,
  StoredEvent,
  SubjectId,
} from "@consentedge/schema";
import { ScopeError } from "./errors.ts";
import type { Instance } from "./instance.ts";
import type { SessionIdentity } from "./options.ts";

/** The one party a request concerns (protocol §2). */
export interface Party {
  /** The party: a person, an organisation or an anonymous visitor. */
  subject: SubjectId;
  /** The person acting. Absent for an anonymous visitor. */
  actor?: SubjectId;
  /** What the actor may do for the party. */
  authority: readonly AuthorityScope[];
}

/** Per-request state. Internal. */
export interface Scope {
  readonly inst: Instance;
  /** Lets work outlive the response. */
  readonly waitUntil: (promise: Promise<unknown>) => void;
  /** The request, in a `fetch` handler. */
  readonly request: Request | undefined;
  /**
   * The path of the request as zones see it (`zonePath`). Absent outside a request, and for a
   * path that does not normalise: decisions are then about the site as a whole.
   */
  readonly path?: string | undefined;
  party: Party | null;
  /** The verified consent header, if the request carried one. */
  readonly token: ConsentTokenClaims | null;
  readonly jurisdiction: Jurisdiction;
  /** Whether the request carried the Global Privacy Control signal. */
  readonly gpc: boolean;
  /** Decisions made in this scope, by declaration. */
  readonly decisions: Map<string, Promise<EntitlementDecision>>;
  /** The declarations the scope actually processed. */
  readonly processed: Set<string>;
  /** Set when the app's session differs from what the middleware knows. */
  identity: { changed: boolean; session: SessionIdentity | null };
  /** The party's records as the app holds them, read at most once. */
  localEvents?: Promise<StoredEvent[]>;
  /** The request body, read at most once. */
  body?: Promise<unknown>;
}

/** The declaration whose code is running. Internal. */
export interface Frame {
  readonly declaration: string;
  /** The labels of everything opened in the frame so far. */
  readonly opened: Set<string>;
}

const scopes = new AsyncLocalStorage<Scope>();
const frames = new AsyncLocalStorage<Frame | undefined>();

/** Runs `fn` in a scope. */
export function runInScope<R>(scope: Scope, fn: () => R): R {
  // A new scope is never inside the declaration code of the scope around it.
  return scopes.run(scope, () => frames.run(undefined, fn));
}

/** The current scope. Throws {@link ScopeError} outside the handlers `withConsentedge` wraps. */
export function currentScope(): Scope {
  const scope = scopes.getStore();
  if (!scope) {
    throw new ScopeError("Called outside the handlers that withConsentedge wraps");
  }
  return scope;
}

/** Runs `fn` as the code of a declaration. */
export function runInFrame<R>(frame: Frame, fn: () => R): R {
  return frames.run(frame, fn);
}

/** The declaration whose code is running, if any. */
export function currentFrame(): Frame | undefined {
  return frames.getStore();
}
