/**
 * Data-subject requests the app fulfils for core (protocol §11): export and erasure, driven by
 * the stores' labels.
 */
import { eraseDeclaration, sendTasks } from "./deletions.ts";
import {
  toTimestamp,
  type RequestKind,
  type RequestStatus,
  type RequestStatusResponse,
  type SubjectId,
  type Timestamp,
} from "@consentedge/schema";
import { postRequestStatus } from "./core-client.ts";
import { ConfigurationError } from "./errors.ts";
import { holdingsDocument } from "./holdings.ts";
import { dependentsOf, type Instance } from "./instance.ts";
import { subjectEvents } from "./state/events.ts";
import { requestTasks, settleHoldings } from "./tasks.ts";

/** How often a request is attempted before it is marked `failed`. */
export const MAX_REQUEST_ATTEMPTS = 5;

/** A request as core sends it. */
export interface IncomingRequest {
  request: string;
  subject: SubjectId;
  declaration?: string | undefined;
  deadline: Timestamp;
}

interface Row {
  id: string;
  kind: RequestKind;
  subject: string;
  declaration: string | null;
  deadline: string;
  status: RequestStatus;
  attempts: number;
  completed_at: string | null;
  download_url: string | null;
  download_expires_at: string | null;
  reported_status: string | null;
  tasks: number | null;
}

async function row(inst: Instance, id: string): Promise<Row | null> {
  return inst.db.prepare(`SELECT * FROM ${inst.t.requests} WHERE id = ?`).bind(id).first<Row>();
}

/**
 * Records a request as pending. `existing` when the same request is known already, `conflict`
 * when the ID is taken by another one.
 */
export async function openRequest(
  inst: Instance,
  kind: RequestKind,
  incoming: IncomingRequest,
): Promise<"created" | "existing" | "conflict"> {
  await inst.ready();
  const now = new Date(inst.now()).toISOString();
  const inserted = await inst.db
    .prepare(
      `INSERT OR IGNORE INTO ${inst.t.requests}
         (id, kind, subject, declaration, deadline, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      incoming.request,
      kind,
      incoming.subject,
      incoming.declaration ?? null,
      incoming.deadline,
      now,
      now,
    )
    .run();
  if (inserted.meta.changes > 0) return "created";
  const known = await row(inst, incoming.request);
  return known?.kind === kind &&
    known.subject === incoming.subject &&
    (known.declaration ?? undefined) === incoming.declaration
    ? "existing"
    : "conflict";
}

function statusOf(request: Row): RequestStatusResponse {
  return {
    id: request.id,
    kind: request.kind,
    status: request.status,
    ...(request.completed_at === null ? {} : { completedAt: request.completed_at as Timestamp }),
    ...(request.kind === "erasure" && request.tasks !== null ? { tasks: request.tasks } : {}),
    ...(request.download_url === null || request.download_expires_at === null
      ? {}
      : {
          download: {
            url: request.download_url,
            expiresAt: request.download_expires_at as Timestamp,
          },
        }),
  };
}

/** The status document of a request (`GET /requests/{id}`), or `null` if it is unknown. */
export async function requestStatus(
  inst: Instance,
  id: string,
): Promise<RequestStatusResponse | null> {
  await inst.ready();
  const request = await row(inst, id);
  return request ? statusOf(request) : null;
}

async function report(inst: Instance, id: string): Promise<void> {
  const request = await row(inst, id);
  if (!request || request.reported_status === request.status) return;
  try {
    await postRequestStatus(inst, id, statusOf(request));
    await inst.db
      .prepare(`UPDATE ${inst.t.requests} SET reported_status = ? WHERE id = ?`)
      .bind(request.status, id)
      .run();
  } catch (error) {
    // Core also asks (`GET /requests/{id}`), and the next run reports again.
    inst.report("request", error);
  }
}

async function fulfil(
  inst: Instance,
  request: Row,
): Promise<{ url: string; expiresAt: string } | null> {
  if (request.kind === "erasure") {
    if (request.declaration === null) {
      for (const store of inst.stores) await store.erase(inst, request.subject);
    } else {
      // The declaration's data, and the data of what depends on it (see deletions.ts).
      await eraseDeclaration(inst, request.subject, request.declaration);
    }
    // What the SDK cannot delete itself becomes a deletion task of this request (protocol §7).
    await settleHoldings(
      inst,
      request.subject,
      request.declaration === null ? undefined : dependentsOf(inst, request.declaration),
      { cause: "erasure", request: request.id },
    );
    return null;
  }
  const { deliverExport } = inst.options;
  if (!deliverExport) throw new ConfigurationError("An export needs the deliverExport option");
  const stores: Record<string, unknown> = {};
  for (const store of inst.stores) stores[store.id] = await store.export(inst, request.subject);
  return deliverExport({
    request: request.id,
    subject: request.subject,
    generatedAt: toTimestamp(inst.now()),
    records: await subjectEvents(inst, request.subject),
    stores,
    holdings: await holdingsDocument(inst, request.subject),
  });
}

/**
 * Works on one request: an erasure removes the subject's data from every store (or only the
 * data labelled with the request's declaration), an export gathers it and hands it to
 * `deliverExport`. A failure leaves the request for the next run, up to
 * {@link MAX_REQUEST_ATTEMPTS}. The status is then reported to core.
 *
 * An erasure is `completed` here when the app's own part is done (protocol §11): its automatic
 * deletion ran and its deletion tasks were sent. While core cannot be reached to take the tasks,
 * the request stays `in_progress`, and that is no failed attempt. The report names the number
 * of tasks; core completes the request when all of them are done.
 *
 * An erasure does not remove the app's copy of the consent records: core holds the records, and
 * the next sync would bring them back. Core erases them on its side.
 */
export async function processRequest(inst: Instance, id: string): Promise<void> {
  await inst.ready();
  const { db, t } = inst;
  const request = await row(inst, id);
  if (!request) return;
  if (request.status === "pending" || request.status === "in_progress") {
    const now = (): string => new Date(inst.now()).toISOString();
    await db
      .prepare(
        `UPDATE ${t.requests} SET status = 'in_progress', attempts = attempts + 1, updated_at = ?
         WHERE id = ?`,
      )
      .bind(now(), id)
      .run();
    try {
      const download = await fulfil(inst, request);
      if (request.kind === "erasure") await sendTasks(inst);
      const made = await requestTasks(inst, id);
      if (made.pending > 0) {
        // Core has not taken every task yet. That is not a failure of the request.
        await db
          .prepare(`UPDATE ${t.requests} SET attempts = attempts - 1 WHERE id = ?`)
          .bind(id)
          .run();
      } else {
        await db
          .prepare(
            `UPDATE ${t.requests} SET status = 'completed', completed_at = ?1, updated_at = ?1,
               download_url = ?2, download_expires_at = ?3, tasks = ?5
             WHERE id = ?4`,
          )
          .bind(
            toTimestamp(inst.now()),
            download?.url ?? null,
            download?.expiresAt ?? null,
            id,
            request.kind === "erasure" ? made.taken : null,
          )
          .run();
      }
    } catch (error) {
      inst.report("request", error);
      if (request.attempts + 1 >= MAX_REQUEST_ATTEMPTS) {
        await db
          .prepare(`UPDATE ${t.requests} SET status = 'failed', updated_at = ? WHERE id = ?`)
          .bind(now(), id)
          .run();
      }
    }
  }
  await report(inst, id);
}

/** Works on every open request and reports every status core has not been told. */
export async function processRequests(
  inst: Instance,
): Promise<{ completed: number; open: number }> {
  await inst.ready();
  const { results } = await inst.db
    .prepare(
      `SELECT id FROM ${inst.t.requests}
       WHERE status IN ('pending', 'in_progress')
          OR reported_status IS NULL OR reported_status <> status
       ORDER BY created_at LIMIT 50`,
    )
    .all<{ id: string }>();
  let completed = 0;
  let open = 0;
  for (const { id } of results) {
    await processRequest(inst, id);
    const status = (await row(inst, id))?.status;
    if (status === "completed") completed++;
    else if (status === "pending" || status === "in_progress") open++;
  }
  return { completed, open };
}
