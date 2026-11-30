/**
 * The policy version in force, as the app last read it from core (protocol §6). Kept in D1 and,
 * for a short time, in the instance.
 */
import {
  PolicyVersionSchema,
  type AddedCategory,
  type DeclarationSnapshot,
  type PolicyVersion,
} from "@consentedge/schema";
import * as v from "valibot";
import { getPolicyInForce } from "../core-client.ts";
import { getMeta, META, setMeta } from "../db/meta.ts";
import type { Instance } from "../instance.ts";

/** What local decisions are made against. */
export interface InForce {
  /** The version's number; `null` when the build stands in for it or nothing is in force. */
  number: number | null;
  declarations: readonly DeclarationSnapshot[];
  categories: readonly AddedCategory[];
}

const KEY = "policy";
const NOTHING: InForce = { number: null, declarations: [], categories: [] };

interface Cached {
  readAt: number;
  version: PolicyVersion | null;
}

async function stored(inst: Instance): Promise<PolicyVersion | null> {
  const cached = inst.cache.get(KEY) as Cached | undefined;
  if (cached && inst.now() - cached.readAt < inst.cacheTtlMs) return cached.version;
  await inst.ready();
  const value = await getMeta(inst, META.policy);
  let version: PolicyVersion | null = null;
  if (value !== undefined) {
    const parsed = v.safeParse(PolicyVersionSchema, JSON.parse(value));
    if (parsed.success) version = parsed.output;
  }
  inst.cache.set(KEY, { readAt: inst.now(), version } satisfies Cached);
  return version;
}

/**
 * The declarations local decisions are made against: those of the policy version in force.
 * Before the app has read one from core, nothing is in force, unless `assumeBuildInForce` lets
 * the build stand in.
 */
export async function inForce(inst: Instance): Promise<InForce> {
  const version = await stored(inst);
  if (version) {
    return {
      number: version.number,
      declarations: version.declarations,
      categories: version.categories,
    };
  }
  if (!inst.options.assumeBuildInForce) return NOTHING;
  return {
    number: null,
    declarations: inst.options.build.declarations as unknown as DeclarationSnapshot[],
    categories: [],
  };
}

/**
 * Reads the policy version in force from core and stores it. Returns whether it changed. Core
 * answering "none in force" leaves the stored version alone.
 */
export async function refreshPolicy(inst: Instance): Promise<boolean> {
  const answer = await getPolicyInForce(inst);
  if (!answer) return false;
  const before = await stored(inst);
  await setMeta(inst, META.policy, JSON.stringify(answer.version));
  inst.cache.set(KEY, { readAt: inst.now(), version: answer.version } satisfies Cached);
  return before?.number !== answer.version.number || before.root !== answer.version.root;
}
