/**
 * Holdings and deletion tasks: where the labelled data of a party went, and the manual steps
 * that remain when it must be deleted (protocol §7, "Holdings and deletion").
 */
import * as v from "valibot";
import { HOLDING_TARGET_KINDS, MAX_DELETION_TEXT_LENGTH } from "./deletion.ts";
import { RequestIdSchema } from "./events.ts";
import { hashCanonical, HashSchema, type Hash } from "./hash.ts";
import { AppSlugSchema, DeclarationIdSchema, SubjectSchema } from "./identifiers.ts";
import { normalizeHost } from "./patterns.ts";
import { TimestampSchema } from "./time.ts";
import { PROTOCOL_VERSION } from "./version.ts";

/** Longest name of a holding's target and longest reference, in characters. */
export const MAX_HOLDING_NAME_LENGTH = 256;
/** Longest reference of a holding, in characters. */
export const MAX_HOLDING_REF_LENGTH = 512;

/** True for the name of a store: 1 to 256 printable ASCII characters without spaces. */
function isStoreName(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= MAX_HOLDING_NAME_LENGTH &&
    [...value].every((char) => char > " " && char <= "~")
  );
}

/**
 * Valibot schema for the target of a holding (protocol §7): the outbound host the data was sent
 * to, in its normalised spelling (`normalizeHost`), or the name of the store it was written to,
 * as the data-path graph names the store (`target` of an output node).
 */
export const HoldingTargetSchema = v.pipe(
  v.strictObject({ kind: v.picklist(HOLDING_TARGET_KINDS), name: v.string() }),
  v.check(
    (value) =>
      value.kind === "host" ? normalizeHost(value.name) === value.name : isStoreName(value.name),
    "Expected a lowercase host name, or a store name of printable ASCII",
  ),
);
/** The target of a holding. */
export type HoldingTarget = v.InferOutput<typeof HoldingTargetSchema>;

/**
 * Valibot schema for the reference of a holding: what finds the data again at the target. A row
 * key, an object key, or a reference the app gave for a recipient. 1 to 512 characters without
 * control characters. It is an identifier, never the value that is held.
 */
export const HoldingRefSchema = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(MAX_HOLDING_REF_LENGTH),
  v.check(
    (value: string) => [...value].every((char) => char >= " " && char !== "\u007F"),
    "Expected a reference without control characters",
  ),
);

/**
 * Valibot schema for a holding (protocol §7): the SDK's note that labelled data of a party is
 * held somewhere. It names the owner party, the declaration the data is labelled with, the
 * target, a reference to find the data again, and the time. Never the value itself. Unknown
 * members are rejected.
 */
export const HoldingSchema = v.strictObject({
  /** The party that owns the data. Holdings are found by it. */
  subject: SubjectSchema,
  declaration: DeclarationIdSchema,
  target: HoldingTargetSchema,
  ref: HoldingRefSchema,
  /** When the data was stored or sent. */
  heldAt: TimestampSchema,
});
/** A holding. */
export type Holding = v.InferOutput<typeof HoldingSchema>;

/**
 * The key under which holdings are the same thing held again: everything but the time. The SDK
 * keeps one holding per key.
 */
export function holdingKey(holding: Omit<Holding, "heldAt">): string {
  return [
    holding.subject,
    holding.declaration,
    holding.target.kind,
    holding.target.name,
    holding.ref,
  ].join("\n");
}

/** Most holdings in one holdings document. */
export const MAX_HOLDINGS_PER_DOCUMENT = 100_000;

/**
 * Valibot schema for the app's answer to "what do you hold of this party" (protocol §7): the
 * party's holdings, sorted by {@link holdingKey}. An export contains it.
 */
export const HoldingsDocumentSchema = v.strictObject({
  v: v.literal(PROTOCOL_VERSION),
  app: AppSlugSchema,
  subject: SubjectSchema,
  generatedAt: TimestampSchema,
  holdings: v.pipe(v.array(HoldingSchema), v.maxLength(MAX_HOLDINGS_PER_DOCUMENT)),
});
/** The holdings of one party. */
export type HoldingsDocument = v.InferOutput<typeof HoldingsDocumentSchema>;

/** Why data must be deleted. */
export const DELETION_CAUSES = [
  /** The party's consent for the declaration ended: a withdrawal, or a later decline. */
  "withdrawal",
  /** An erasure request. The task names the request. */
  "erasure",
] as const;
/** One of {@link DELETION_CAUSES}. */
export type DeletionCause = (typeof DELETION_CAUSES)[number];

/**
 * Valibot schema for a deletion task (protocol §7): one holding whose deletion is a manual step
 * for the privacy contact. The app makes it from the holding and the declaration's deletion rule
 * (`deletionFor`) and sends it to core. Unknown members are rejected.
 */
export const DeletionTaskSchema = v.pipe(
  v.strictObject({
    v: v.literal(PROTOCOL_VERSION),
    app: AppSlugSchema,
    subject: SubjectSchema,
    declaration: DeclarationIdSchema,
    target: HoldingTargetSchema,
    ref: HoldingRefSchema,
    /** The text of the rule; empty when no rule names the target. */
    instructions: v.pipe(v.string(), v.maxLength(MAX_DELETION_TEXT_LENGTH)),
    cause: v.picklist(DELETION_CAUSES),
    /** The erasure request the task belongs to. Present exactly when `cause` is `erasure`. */
    request: v.exactOptional(RequestIdSchema),
    /** When the app made the task. */
    createdAt: TimestampSchema,
  }),
  v.check(
    (task) => (task.cause === "erasure") === (task.request !== undefined),
    "A task names a request exactly when its cause is an erasure",
  ),
);
/** A deletion task as the app sends it. */
export type DeletionTask = v.InferOutput<typeof DeletionTaskSchema>;
/** A deletion task before parsing. */
export type DeletionTaskInput = v.InferInput<typeof DeletionTaskSchema>;

/**
 * The ID of a deletion task: the hash of its canonical content (protocol §7). The same task sent
 * again has the same ID, so sending is idempotent.
 */
export async function deletionTaskId(task: DeletionTask | DeletionTaskInput): Promise<Hash> {
  return hashCanonical(task);
}

/** The states of a deletion task at core. */
export const DELETION_TASK_STATUSES = ["open", "done"] as const;
/** One of {@link DELETION_TASK_STATUSES}. */
export type DeletionTaskStatus = (typeof DELETION_TASK_STATUSES)[number];

/**
 * Valibot schema for a deletion task as core keeps it: the task, its ID, and whether the privacy
 * contact marked it done.
 */
export const StoredDeletionTaskSchema = v.object({
  id: HashSchema,
  task: DeletionTaskSchema,
  status: v.picklist(DELETION_TASK_STATUSES),
  /** When it was marked done; `null` while it is open. */
  doneAt: v.nullable(TimestampSchema),
});
/** A deletion task as core keeps it. */
export type StoredDeletionTask = v.InferOutput<typeof StoredDeletionTaskSchema>;

/** Where an erasure request stands. */
export interface ErasureProgress {
  /** True when the request is complete: core may record `request_completed`. */
  complete: boolean;
  /**
   * What it waits for: `app` until the app reports the request as completed and core holds as
   * many tasks as the app says it made; `tasks` while a task is open; `null` when complete.
   */
  waitingFor: "app" | "tasks" | null;
  /** The number of open tasks core holds for the request. */
  open: number;
}

/**
 * Says whether an erasure request is complete (protocol §7, "Holdings and deletion"). It is
 * complete only when all of this holds:
 *
 * 1. the app reported the request as `completed`: its automatic deletion ran;
 * 2. core holds at least as many deletion tasks of the request as the app says it made
 *    (`expected`; none when the app said nothing);
 * 3. every one of those tasks is `done`.
 */
export function erasureProgress(input: {
  /** The status the app last reported for the request. */
  reported: string;
  /** The number of deletion tasks the app says it made for the request. */
  expected?: number | undefined;
  /** The tasks core holds for the request. */
  tasks: readonly { status: DeletionTaskStatus }[];
}): ErasureProgress {
  const open = input.tasks.filter((task) => task.status === "open").length;
  if (input.reported !== "completed" || input.tasks.length < (input.expected ?? 0)) {
    return { complete: false, waitingFor: "app", open };
  }
  return open > 0
    ? { complete: false, waitingFor: "tasks", open }
    : { complete: true, waitingFor: null, open };
}
