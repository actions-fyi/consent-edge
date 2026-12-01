/**
 * Queues of labelled data. A message travels in an envelope with its labels and the party it
 * concerns, so that the consumer handles it for the same party, under the same rules.
 */
import {
  AuthoritySchema,
  jurisdictionCode,
  SubjectSchema,
  type SubjectId,
} from "@consentedge/schema";
import * as v from "valibot";
import { LabelError } from "../errors.ts";
import { dropHoldingsAt, requireRef, storeTarget } from "../holdings.ts";
import { seal, type Labelled } from "../labelled.ts";
import { jurisdictionOfCode, partyScope } from "../party.ts";
import type { Refused } from "../refused.ts";
import type { DeclarationId, Reach } from "../register.ts";
import { currentScope, runInScope } from "../scope.ts";
import { unwrap, wrap } from "./envelope.ts";
import type { Held } from "./kv.ts";
import { bindingOf, requireIdentifier, requireRegistered, Store } from "./store.ts";
import { admit, hold, labelsOf, type Written } from "./write.ts";

/** The definition of a queue. */
export interface QueueDefinition<
  D extends string,
  S extends v.GenericSchema | undefined = undefined,
> {
  /** The declaration the messages belong to. */
  declaration: D;
  /** Validates what is received. Without it a message is `unknown`. */
  schema?: S;
}

const SenderSchema = v.object({
  party: v.nullable(
    v.object({
      subject: SubjectSchema,
      actor: v.exactOptional(SubjectSchema),
      authority: v.union([AuthoritySchema, v.tuple([])]),
    }),
  ),
  region: v.nullable(v.string()),
  gpc: v.boolean(),
  /** The reference of the message's holding. Messages sent before holdings have none. */
  ref: v.exactOptional(v.string()),
});

/** A queue of labelled data. Made with {@link queue}. */
export class QueueStore<D extends string, S extends v.GenericSchema | undefined> extends Store {
  readonly id: string;
  readonly binding: string;
  readonly definition: QueueDefinition<D, S>;
  readonly declarations: readonly string[];

  constructor(binding: string, definition: QueueDefinition<D, S>) {
    super();
    requireIdentifier(binding, "A binding name");
    this.id = `queue:${binding}`;
    this.binding = binding;
    this.definition = definition;
    this.declarations = [definition.declaration];
  }

  /**
   * Sends a message. A labelled value fits when every one of its labels is the queue's
   * declaration or one it depends on. If the current party is not entitled to the declaration,
   * nothing is sent and the answer is a `Refused`. The message carries the current party and
   * its jurisdiction.
   *
   * While the message is in transit the party has a holding at the queue. Its reference is
   * `ref`, an identifier the app gives (never the value), or one the SDK makes up.
   */
  async send(
    value: Held<S> | Labelled<Held<S>, Reach<D>> | Refused,
    options: { delaySeconds?: number; ref?: string } = {},
  ): Promise<Written | Refused> {
    const scope = currentScope();
    requireRegistered(scope.inst, this);
    const { declaration } = this.definition;
    const admitted = await admit(scope, [{ declaration, value }]);
    if (!Array.isArray(admitted)) return admitted;
    const ref = options.ref === undefined ? crypto.randomUUID() : requireRef(options.ref);
    const message = {
      ...wrap(labelsOf(declaration, value), admitted[0]),
      party: scope.party,
      region: jurisdictionCode(scope.jurisdiction) ?? null,
      gpc: scope.gpc,
      ref,
    };
    await hold(scope, this, [declaration], undefined, ref);
    await bindingOf<Queue>(scope.inst, this).send(message, {
      contentType: "json",
      ...(options.delaySeconds === undefined ? {} : { delaySeconds: options.delaySeconds }),
    });
    return { changes: 1 };
  }

  /**
   * Handles one received message: runs `handler` with the labelled value, for the party the
   * message was sent for. Declaration code in the handler is checked against that party's
   * consent as it is now, from the app's own records. Throws a `LabelError` for a message that
   * was not sent through the SDK.
   */
  async receive<R>(
    message: { readonly body: unknown },
    handler: (value: Labelled<Held<S>, Reach<D>>) => R | Promise<R>,
  ): Promise<R> {
    const scope = currentScope();
    requireRegistered(scope.inst, this);
    const { declaration, schema } = this.definition;
    const { labels, body } = unwrap(scope.inst, { id: this.id, declaration, schema }, message.body);
    const sender = v.safeParse(SenderSchema, message.body);
    if (!sender.success) {
      throw new LabelError("invalid_envelope", `A message in ${this.id} names no sender`, [
        declaration,
      ]);
    }
    const { party, region, gpc, ref } = sender.output;
    const child = partyScope(
      scope,
      party === null
        ? null
        : {
            subject: party.subject as SubjectId,
            ...(party.actor === undefined ? {} : { actor: party.actor }),
            authority: party.authority,
          },
      jurisdictionOfCode(region),
      gpc,
    );
    const result = await runInScope(child, () =>
      handler(seal(body, labels) as Labelled<Held<S>, Reach<D>>),
    );
    // The message was handled: it is no longer in transit. A handler that throws leaves the
    // holding, as the queue delivers the message again.
    if (ref !== undefined) await dropHoldingsAt(scope.inst, storeTarget(this.id), { ref });
    return result;
  }

  /** @internal Messages are in transit: there is nothing to erase. The consumer decides anew. */
  async erase(): Promise<void> {}
  /** @internal Messages are in transit: there is nothing to export. */
  async export(): Promise<unknown> {
    return [];
  }
  /** @internal Messages are in transit: there is nothing to sweep. */
  async sweep(): Promise<void> {}
}

/**
 * Declares a queue of labelled data.
 *
 * ```ts
 * export const jobs = queue("JOBS", { declaration: "newsletter" });
 * ```
 *
 * `binding` is the name of the queue producer binding in the Worker's `env`. List the queue in
 * the `stores` option.
 */
export function queue<
  const D extends DeclarationId,
  S extends v.GenericSchema | undefined = undefined,
>(binding: string, definition: QueueDefinition<D, S>): QueueStore<D, S> {
  return new QueueStore(binding, definition);
}
