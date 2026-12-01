/**
 * Bodies of the deletion task endpoints (protocol §7, "Holdings and deletion"; §11): the app
 * sends the manual steps a withdrawal or an erasure leaves, the privacy contact marks them done.
 */
import * as v from "valibot";
import {
  DELETION_TASK_STATUSES,
  DeletionTaskSchema,
  StoredDeletionTaskSchema,
} from "../holdings.ts";
import { HashSchema } from "../hash.ts";

/** Most deletion tasks in one request, and in one page of a listing. */
export const MAX_DELETION_TASKS_PER_BATCH = 500;

/**
 * Valibot schema for the request of `POST /v1/apps/{app}/deletion-tasks`: 1 to 500 deletion
 * tasks without `id`. Core computes the IDs (`deletionTaskId`), so sending a task again changes
 * nothing.
 */
export const DeletionTasksRequestSchema = v.strictObject({
  tasks: v.pipe(
    v.array(DeletionTaskSchema),
    v.minLength(1),
    v.maxLength(MAX_DELETION_TASKS_PER_BATCH),
  ),
});
/** Request body of `POST /v1/apps/{app}/deletion-tasks`. */
export type DeletionTasksRequest = v.InferOutput<typeof DeletionTasksRequestSchema>;

/** Why a deletion task was rejected although it is well-formed. */
export const DELETION_TASK_REJECTION_REASONS = [
  /** The task's app is not the calling app, or its subject belongs to another app. */
  "foreign_app",
  /** Core does not know the erasure request the task names for this subject. */
  "unknown_request",
] as const;
/** One of {@link DELETION_TASK_REJECTION_REASONS}. */
export type DeletionTaskRejectionReason = (typeof DELETION_TASK_REJECTION_REASONS)[number];

/** Valibot schema for the outcome of one deletion task, in request order. */
export const DeletionTaskResultSchema = v.variant("status", [
  v.object({ id: HashSchema, status: v.literal("stored") }),
  v.object({ id: HashSchema, status: v.literal("duplicate") }),
  v.object({
    id: HashSchema,
    status: v.literal("rejected"),
    reason: v.picklist(DELETION_TASK_REJECTION_REASONS),
  }),
]);
/** Outcome of one deletion task of a request. */
export type DeletionTaskResult = v.InferOutput<typeof DeletionTaskResultSchema>;

/** Valibot schema for the response of `POST /v1/apps/{app}/deletion-tasks`. */
export const DeletionTasksResponseSchema = v.object({
  results: v.array(DeletionTaskResultSchema),
});
/** Response body of `POST /v1/apps/{app}/deletion-tasks`. */
export type DeletionTasksResponse = v.InferOutput<typeof DeletionTasksResponseSchema>;

/**
 * The query parameters of `GET /v1/apps/{app}/deletion-tasks`: `status` (`open` or `done`),
 * `subject`, `request` (an erasure request ID) and `cursor` (the `next` of the answer before).
 * All are optional and narrow the list.
 */
export const DELETION_TASKS_QUERY = ["status", "subject", "request", "cursor"] as const;

/**
 * Valibot schema for the response of `GET /v1/apps/{app}/deletion-tasks`: the tasks, oldest
 * first, at most 500, and the cursor of the next page, or `null` when there is none.
 */
export const DeletionTasksListResponseSchema = v.object({
  tasks: v.pipe(v.array(StoredDeletionTaskSchema), v.maxLength(MAX_DELETION_TASKS_PER_BATCH)),
  next: v.nullable(v.pipe(v.string(), v.minLength(1), v.maxLength(256))),
});
/** Response body of `GET /v1/apps/{app}/deletion-tasks`. */
export type DeletionTasksListResponse = v.InferOutput<typeof DeletionTasksListResponseSchema>;

/** Valibot schema for the status filter of the listing. */
export const DeletionTaskStatusSchema = v.picklist(DELETION_TASK_STATUSES);

/**
 * Valibot schema for the response of `POST /v1/apps/{app}/deletion-tasks/{id}/done`: the task as
 * it is now. Marking a task done again changes nothing.
 */
export const DeletionTaskDoneResponseSchema = v.object({ task: StoredDeletionTaskSchema });
/** Response body of `POST /v1/apps/{app}/deletion-tasks/{id}/done`. */
export type DeletionTaskDoneResponse = v.InferOutput<typeof DeletionTaskDoneResponseSchema>;
