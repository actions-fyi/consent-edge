/**
 * `declaration(id)`: ties code to a declaration, in code. One function, used as a standard
 * decorator on class members and as a wrapper of plain functions.
 */
import { ConfigurationError, LabelError } from "./errors.ts";
import { decide } from "./decide.ts";
import {
  isLabelled,
  reveal,
  seal,
  type Labelled,
  type LabelsOf,
  type ValueOf,
} from "./labelled.ts";
import { Refused } from "./refused.ts";
import type { DeclarationId, Reach } from "./register.ts";
import { currentFrame, currentScope, runInFrame, type Frame, type Scope } from "./scope.ts";

/**
 * What the code of declaration `Id` accepts for a parameter of type `T`: a value labelled within
 * the reach of the declaration, a plain value, or the refusal of an earlier step.
 */
export type Usable<T, Id extends string> = Labelled<T, Reach<Id>> | Refused | T;

/**
 * A plain function wrapped by `declaration(id)`. It takes labelled values where the function
 * takes plain ones, and answers a value labelled with the declaration and with every label that
 * went in, or a refusal. A labelled value the function returns is not wrapped again: its labels
 * are added.
 */
export type Step<Id extends string, A extends readonly unknown[], R> = <
  const P extends { readonly [K in keyof A]: Usable<A[K], Id> },
>(
  ...args: P
) => Promise<
  | Labelled<
      ValueOf<Exclude<Awaited<R>, Refused>>,
      Id | LabelsOf<Exclude<Awaited<R>, Refused>> | LabelsOf<P[number]>
    >
  | Refused
>;

/** What a member decorated with `declaration(id)` returns. */
export type StepResult<T, D extends string> = Promise<Labelled<T, D> | Refused>;

/**
 * Checks the signature of a decorated member: no parameter may carry a label outside the reach
 * of the declaration, and the result must be labelled with the declaration and with every label
 * of the parameters. The member is `unknown` when it fits and an object naming the offending
 * declarations when it does not.
 */
export type CheckMember<Id extends string, A extends readonly unknown[], D extends string> = [
  Exclude<LabelsOf<A[number]>, Reach<Id>>,
] extends [never]
  ? [Id | LabelsOf<A[number]>] extends [D]
    ? unknown
    : { "the result must also be labelled with": Exclude<Id | LabelsOf<A[number]>, D> }
  : {
      "a parameter is labelled outside the reach of the declaration": Exclude<
        LabelsOf<A[number]>,
        Reach<Id>
      >;
    };

/** What `declaration(id)` returns: a decorator for class methods and a wrapper for functions. */
export interface DeclarationMarker<Id extends string> {
  /**
   * As a wrapper: `const step = declaration("id")((plain: T) => result)`. The second parameter
   * is there for the compiler only: it keeps a decorator from being read as a wrapper, so that
   * a decorator that does not fit is reported with the reason given by the signature below.
   */
  <A extends readonly unknown[], R>(fn: (...args: A) => R, context?: undefined): Step<Id, A, R>;
  /** As a decorator: `@declaration("id") async method(input: Labelled<…>): StepResult<…>`. */
  <This, A extends readonly unknown[], T, D extends string>(
    method: ((this: This, ...args: A) => StepResult<T, D>) & CheckMember<Id, A, D>,
    context: ClassMethodDecoratorContext<This, (this: This, ...args: A) => StepResult<T, D>>,
  ): (this: This, ...args: A) => StepResult<T, D>;
}

function reachOf(scope: Scope, id: string): ReadonlySet<string> {
  const reach = scope.inst.reach.get(id);
  if (!reach) throw new ConfigurationError(`The build has no declaration ${id}`);
  return reach;
}

/** Throws unless every label is within the reach of the declaration. */
export function requireWithinReach(scope: Scope, id: string, labels: readonly string[]): void {
  const reach = reachOf(scope, id);
  const outside = labels.filter((entry) => !reach.has(entry));
  if (outside.length > 0) {
    throw new LabelError(
      "outside_reach",
      `Data labelled ${outside.toSorted().join(", ")} cannot be used by ${id}: it does not depend on them`,
      outside,
    );
  }
}

async function run(
  id: string,
  fn: (...args: unknown[]) => unknown,
  self: unknown,
  args: readonly unknown[],
  openArguments: boolean,
): Promise<Labelled<unknown, string> | Refused> {
  const scope = currentScope();
  // A step that did not run cannot feed the next one.
  const refused = args.find((arg) => arg instanceof Refused);
  if (refused) return refused;
  const opened = new Set<string>([id]);
  for (const arg of args) {
    if (!isLabelled(arg)) continue;
    requireWithinReach(scope, id, arg.labels);
    for (const entry of arg.labels) opened.add(entry);
  }
  const decision = await decide(scope, id);
  if (!decision.entitled) return new Refused(id, decision.reason as never, decision.dependency);
  for (const entry of opened) scope.processed.add(entry);
  const frame: Frame = { declaration: id, opened };
  const passed = openArguments ? args.map((arg) => (isLabelled(arg) ? reveal(arg) : arg)) : args;
  const result = await runInFrame(frame, () => fn.apply(self, [...passed]));
  if (result instanceof Refused) return result;
  if (!isLabelled(result)) return seal(result, [...opened]);
  // The code labelled its result itself; whatever it opened afterwards still counts.
  return seal(reveal(result), [...opened, ...result.labels]);
}

/**
 * Ties code to a declaration of the build. When the code is about to run, the SDK checks the
 * current party's consent for the declaration, with its dependencies and its jurisdiction
 * (protocol §8). If the party is not entitled, the code does not run and the result is a
 * `Refused`.
 *
 * As a wrapper of a plain function, the function is written with plain parameters; callers pass
 * labelled values, which are opened for it:
 *
 * ```ts
 * const compose = declaration("newsletter")((user: User, edition: Edition): Draft => ...);
 * const draft = await compose(user, edition); // Labelled<Draft, "newsletter" | ...> | Refused
 * ```
 *
 * As a decorator on a class method, the method is written with labelled parameters, opens them
 * with `open` and labels its result with `label`:
 *
 * ```ts
 * class Newsletter {
 *   @declaration("newsletter")
 *   async compose(user: Labelled<User, "account">): StepResult<Draft, "newsletter" | "account"> {
 *     return label(draftFor(open(user)));
 *   }
 * }
 * ```
 *
 * Either way a value can only go in if every one of its labels is the declaration or one it
 * depends on, and the result carries the declaration and every label that went in.
 */
export function declaration<const Id extends DeclarationId>(id: Id): DeclarationMarker<Id> {
  const marker = (
    fn: (...args: unknown[]) => unknown,
    context?: ClassMethodDecoratorContext,
  ): unknown => {
    if (typeof fn !== "function") {
      throw new ConfigurationError("declaration(id) marks a function or a class method");
    }
    if (context !== undefined) {
      if (context.kind !== "method") {
        throw new ConfigurationError("declaration(id) decorates class methods only");
      }
      return function (this: unknown, ...args: unknown[]) {
        return run(id, fn, this, args, false);
      };
    }
    return (...args: unknown[]) => run(id, fn, undefined, args, true);
  };
  return marker as DeclarationMarker<Id>;
}

function frameFor(what: string): Frame {
  const frame = currentFrame();
  if (!frame) {
    throw new LabelError(
      "outside_declaration",
      `${what} is only possible inside code marked with declaration(id)`,
    );
  }
  return frame;
}

/**
 * Opens a labelled value inside the code of a declaration. Every label of the value must be the
 * declaration or one it depends on; otherwise, and outside declaration code, it throws a
 * `LabelError`.
 */
export function open<T>(value: Labelled<T, string>): T {
  const frame = frameFor("Opening a labelled value");
  const scope = currentScope();
  requireWithinReach(scope, frame.declaration, value.labels);
  for (const entry of value.labels) {
    frame.opened.add(entry);
    scope.processed.add(entry);
  }
  return reveal(value);
}

/**
 * Labels a value made inside the code of a declaration: with the declaration and with every
 * label opened in it so far. For decorated methods, whose results must be labelled values. The
 * type leaves the labels to the method's declared result, which the decorator checks.
 */
export function label<T>(value: T): Labelled<T, never> {
  const frame = frameFor("Labelling a result");
  return seal(value, [...frame.opened]) as Labelled<T, never>;
}

/** The declaration whose code is running, for the SDK's outputs. */
export function requireFrame(what: string): Frame {
  return frameFor(what);
}
