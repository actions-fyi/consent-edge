/**
 * Checkpoints of the log head (protocol §7: "Core additionally chains its own log ... for tamper
 * evidence").
 *
 * The chain in the database shows that no entry was changed, but not that none is missing at the
 * end, and whoever can write the table could compute a whole new chain. So the scheduled run
 * signs the head of the log (position and entry hash) with core's key and keeps it outside the
 * database, in the archive bucket. Verification compares the log with the latest checkpoint: the
 * entry at the checkpoint's position must still be there with the same hash. A log that was cut
 * back or rewritten before that position no longer matches, and the checkpoint cannot be forged
 * without core's signing key.
 */
import {
  asHash,
  decodeJws,
  importPublicJwk,
  parseClaims,
  signJwt,
  toTimestamp,
  verifyJws,
} from "@consentedge/schema";
import { publicKeys, signingKey } from "../auth/signing-key.ts";
import type { Store } from "../store/index.ts";
import type { Checkpoint, CheckpointCheck } from "./checkpoint-types.ts";

export type { Checkpoint, CheckpointCheck } from "./checkpoint-types.ts";

/** Where the latest checkpoint is kept in the archive bucket. */
export const CHECKPOINT_KEY = "log/checkpoint.jwt";

/** `typ` of a checkpoint, so that no other token of core's can stand in for one. */
const CHECKPOINT_TYP = "ce-log-checkpoint+jwt";

type KeyEnv = Pick<Env, "SIGNING_KEY" | "RETIRED_PUBLIC_KEYS">;

async function readCheckpoint(
  bucket: R2Bucket,
  env: KeyEnv,
): Promise<Checkpoint | "invalid" | null> {
  const object = await bucket.get(CHECKPOINT_KEY);
  if (!object) return null;
  try {
    const token = await object.text();
    // A checkpoint does not expire, so it is a signed statement, not a token with a lifetime.
    const { kid, typ } = decodeJws(token).header;
    const jwk = (await publicKeys(env)).find((key) => key.kid === kid);
    if (!jwk || typ !== CHECKPOINT_TYP) return "invalid";
    const verified = await verifyJws(token, await importPublicJwk(jwk), { algorithms: ["EdDSA"] });
    const claims = parseClaims(verified.payload);
    const { seq, hash, at } = claims;
    if (!Number.isSafeInteger(seq) || typeof hash !== "string" || typeof at !== "string") {
      return "invalid";
    }
    return { seq: seq as number, hash: asHash(hash), at };
  } catch {
    return "invalid";
  }
}

/** Compares the log with the latest checkpoint. */
export async function checkCheckpoint(
  store: Store,
  bucket: R2Bucket,
  env: KeyEnv,
): Promise<CheckpointCheck> {
  const checkpoint = await readCheckpoint(bucket, env);
  if (checkpoint === null) return { status: "none", ok: true };
  if (checkpoint === "invalid") return { status: "invalid", ok: false };
  if (checkpoint.seq === 0) return { status: "ok", ok: true, checkpoint };
  const hash = await store.entryHash(checkpoint.seq);
  const status = hash === null ? "truncated" : hash === checkpoint.hash ? "ok" : "rewritten";
  return { status, ok: status === "ok", checkpoint };
}

/**
 * Signs the current head of the log and stores it as the latest checkpoint. A log that no longer
 * matches the stored checkpoint gets no new one: the evidence stays until somebody has looked.
 * Returns the checkpoint written, or null if none was.
 */
export async function writeCheckpoint(
  store: Store,
  bucket: R2Bucket,
  env: KeyEnv,
  now: number,
): Promise<Checkpoint | null> {
  const previous = await checkCheckpoint(store, bucket, env);
  if (!previous.ok) return null;
  const head = await store.logHead();
  if (previous.checkpoint && previous.checkpoint.seq >= head.seq) return null;
  const checkpoint: Checkpoint = { seq: head.seq, hash: head.hash, at: toTimestamp(now) };
  const key = await signingKey(env);
  const token = await signJwt({ ...checkpoint }, key.privateKey, {
    kid: key.kid,
    typ: CHECKPOINT_TYP,
  });
  await bucket.put(CHECKPOINT_KEY, token, { httpMetadata: { contentType: "application/jwt" } });
  return checkpoint;
}
