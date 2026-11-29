/**
 * Data-subject requests the app fulfils for core (protocol §10): export and erasure, with their
 * state kept in the app's database.
 */
import {
  toTimestamp,
  type PurposeId,
  type RequestKind,
  type RequestStatus,
  type RequestStatusResponse,
  type SubjectId,
  type Timestamp,
} from "@consentedge/schema";
import type { ExportBundle } from "./config.ts";
import type { Context } from "./context.ts";
import { postRequestStatus } from "./core-client.ts";
import { storesWithoutErase } from "./coverage.ts";
import { ConfigurationError, MissingCallbackError } from "./errors.ts";
import { subjectEvents } from "./state/events.ts";
import { loadSnapshot } from "./state/snapshot.ts";

/** How often a request is tried before it is marked `failed`. */
export const MAX_REQUEST_ATTEMPTS = 5;
/** After this long, a request left `in_progress` (an interrupted run) is taken up again. */
const STALE_AFTER_MS = 15 * 60 * 1000;

/** A request as core hands it to the app. */
export interface IncomingRequest {
  /** Core's request ID; the app tracks the request under the same ID. */
  request: string;
  subject: SubjectId;
  purpose?: PurposeId | undefined;
  deadline: Timestamp;
}

interface RequestRow {
  id: string;
  kind: RequestKind;
  subject: string;
  purpose: string | null;
  deadline: string;
  status: RequestStatus;
  attempts: number;
  completed_at: string | null;
  download_url: string | null;
  download_expires_at: string | null;
  reported_status: string | null;
}

async function readRequest(ctx: Context, id: string): Promise<RequestRow | null> {
  return ctx.db
    .prepare(`SELECT * FROM ${ctx.t.requests} WHERE id = ?`)
    .bind(id)
    .first<RequestRow>();
}

/**
 * Records a request as `pending`. Idempotent: the same request again changes nothing. Returns
 * `conflict` when the ID is already used for another kind or subject.
 */
export async function openRequest(
  ctx: Context,
  kind: RequestKind,
  incoming: IncomingRequest,
): Promise<"created" | "exists" | "conflict"> {
  await ctx.ready();
  const nowIso = toTimestamp(ctx.now());
  const inserted = await ctx.db
    .prepare(
      `INSERT OR IGNORE INTO ${ctx.t.requests}
         (id, kind, subject, purpose, deadline, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      incoming.request,
      kind,
      incoming.subject,
      incoming.purpose ?? null,
      incoming.deadline,
      nowIso,
      nowIso,
    )
    .run();
  if (inserted.meta.changes > 0) return "created";
  const existing = await readRequest(ctx, incoming.request);
  const same =
    existing?.kind === kind &&
    existing.subject === incoming.subject &&
    existing.purpose === (incoming.purpose ?? null);
  return same ? "exists" : "conflict";
}

function statusDocument(row: RequestRow): RequestStatusResponse {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    ...(row.completed_at === null ? {} : { completedAt: row.completed_at }),
    ...(row.download_url === null || row.download_expires_at === null
      ? {}
      : { download: { url: row.download_url, expiresAt: row.download_expires_at } }),
  };
}

/** The status of a request, as `GET /requests/{id}` reports it; `null` for an unknown ID. */
export async function requestStatus(
  ctx: Context,
  id: string,
): Promise<RequestStatusResponse | null> {
  await ctx.ready();
  const row = await readRequest(ctx, id);
  return row ? statusDocument(row) : null;
}

/**
 * Reports a finished request to core (`POST /v1/requests/{id}/status`), so that core records the
 * completion without waiting for its next poll. Never throws: if core cannot be reached the
 * report stays owed and the scheduled run sends it. Returns whether core has it now.
 */
export async function reportRequest(ctx: Context, id: string): Promise<boolean> {
  const row = await readRequest(ctx, id);
  if (!row || (row.status !== "completed" && row.status !== "failed")) return false;
  if (row.reported_status === row.status) return true;
  try {
    // A request core does not know (a 404) is not reported again either.
    await postRequestStatus(ctx, id, statusDocument(row));
  } catch (error) {
    ctx.report("request", error);
    return false;
  }
  await ctx.db
    .prepare(`UPDATE ${ctx.t.requests} SET reported_status = ? WHERE id = ? AND status = ?`)
    .bind(row.status, id, row.status)
    .run();
  return true;
}

async function runExport(
  ctx: Context,
  row: RequestRow,
): Promise<{ url: string; expiresAt: string }> {
  const deliverExport = ctx.options.deliverExport;
  if (!deliverExport) {
    throw new ConfigurationError("An export was requested but deliverExport is not configured");
  }
  const stores: Record<string, unknown> = {};
  for (const [id, handlers] of Object.entries(ctx.options.stores ?? {})) {
    if (handlers.export) stores[id] = await handlers.export({ subject: row.subject });
  }
  const bundle: ExportBundle = {
    request: row.id,
    subject: row.subject,
    generatedAt: toTimestamp(ctx.now()),
    records: await subjectEvents(ctx, row.subject),
    stores,
  };
  return deliverExport(bundle);
}

/**
 * Erases by calling the `erase` callback of every store. Before anything is erased, the stores
 * the erasure has to reach are checked for a callback: a request is not completed while a
 * declared store that holds the subject's data, a derived one included, is left untouched
 * (legal rules R1, R4). Throws {@link MissingCallbackError} naming the stores.
 */
async function runErasure(ctx: Context, row: RequestRow): Promise<void> {
  const snapshot = await loadSnapshot(ctx);
  const manifest = snapshot.manifest ?? ctx.generated.manifest;
  const uncovered = storesWithoutErase(manifest, ctx.options.stores, row.purpose);
  if (uncovered.length > 0) throw new MissingCallbackError("erase", uncovered);
  const declared = new Map(manifest.stores.map((store) => [store.id, store]));
  for (const [id, handlers] of Object.entries(ctx.options.stores ?? {})) {
    if (!handlers.erase) continue;
    if (row.purpose === null) {
      await handlers.erase({ subject: row.subject });
      continue;
    }
    // One purpose only: the store's items that are kept for nothing else.
    const items = Object.entries(declared.get(id)?.items ?? {})
      .filter(([, purposes]) => purposes.length === 1 && purposes[0] === row.purpose)
      .map(([item]) => item);
    if (items.length > 0) {
      await handlers.erase({ subject: row.subject, purpose: row.purpose, items });
    }
  }
}

/**
 * Fulfils one request by calling the app's store callbacks. Takes the request only if it is
 * `pending`, so two runs cannot both work on it. A failure puts it back to `pending` until
 * {@link MAX_REQUEST_ATTEMPTS} is reached, then it is `failed`. A finished request is reported to
 * core. Returns the resulting status, or `null` when the request was not pending.
 */
export async function processRequest(ctx: Context, id: string): Promise<RequestStatus | null> {
  await ctx.ready();
  const { db, t } = ctx;
  const taken = await db
    .prepare(
      `UPDATE ${t.requests} SET status = 'in_progress', attempts = attempts + 1, updated_at = ?
       WHERE id = ? AND status = 'pending'`,
    )
    .bind(toTimestamp(ctx.now()), id)
    .run();
  if (taken.meta.changes === 0) return null;
  const row = await readRequest(ctx, id);
  if (!row) return null;
  try {
    const download = row.kind === "export" ? await runExport(ctx, row) : undefined;
    if (row.kind === "erasure") await runErasure(ctx, row);
    const nowIso = toTimestamp(ctx.now());
    await db
      .prepare(
        `UPDATE ${t.requests} SET status = 'completed', completed_at = ?, updated_at = ?,
           download_url = ?, download_expires_at = ?
         WHERE id = ?`,
      )
      .bind(nowIso, nowIso, download?.url ?? null, download?.expiresAt ?? null, id)
      .run();
    await reportRequest(ctx, id);
    return "completed";
  } catch (error) {
    const status: RequestStatus = row.attempts >= MAX_REQUEST_ATTEMPTS ? "failed" : "pending";
    await db
      .prepare(`UPDATE ${t.requests} SET status = ?, updated_at = ? WHERE id = ?`)
      .bind(status, toTimestamp(ctx.now()), id)
      .run();
    ctx.report("request", error);
    if (status === "failed") await reportRequest(ctx, id);
    return status;
  }
}

/**
 * Works on open requests, nearest deadline first: pending ones, and ones an interrupted run left
 * `in_progress`. Then reports to core the finished requests it has not been told about. Returns
 * how many were completed.
 */
export async function processRequests(
  ctx: Context,
  options: { limit?: number } = {},
): Promise<{ completed: number; open: number }> {
  await ctx.ready();
  const { db, t } = ctx;
  await db
    .prepare(
      `UPDATE ${t.requests} SET status = 'pending' WHERE status = 'in_progress' AND updated_at < ?`,
    )
    .bind(toTimestamp(ctx.now() - STALE_AFTER_MS))
    .run();
  const { results } = await db
    .prepare(`SELECT id FROM ${t.requests} WHERE status = 'pending' ORDER BY deadline LIMIT ?`)
    .bind(options.limit ?? 20)
    .all<{ id: string }>();
  let completed = 0;
  for (const { id } of results) {
    if ((await processRequest(ctx, id)) === "completed") completed++;
  }
  const owed = await db
    .prepare(
      `SELECT id FROM ${t.requests}
       WHERE status IN ('completed', 'failed') AND reported_status IS NOT status
       ORDER BY updated_at LIMIT ?`,
    )
    .bind(options.limit ?? 20)
    .all<{ id: string }>();
  for (const { id } of owed.results) {
    // One unreachable core is enough to know: the next run tries again.
    if (!(await reportRequest(ctx, id))) break;
  }
  return { completed, open: results.length - completed };
}
