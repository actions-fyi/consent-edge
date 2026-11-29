/**
 * Deployer sections and policy versions in the admin API (protocol §5; architecture,
 * "Policy change").
 */
import {
  AppSlugSchema,
  computeMinimumTier,
  DocumentSchema,
  hashSection,
  HashSchema,
  LocaleSchema,
  normalizeSectionText,
  PolicyVersionStateSchema,
  RegionSchema,
  TierSchema,
  TimestampSchema,
  timestampMs,
  toTimestamp,
} from "@consentedge/schema";
import type { Hash } from "@consentedge/schema";
import { Hono, type Context } from "hono";
import * as v from "valibot";
import { forbidden } from "../auth/refusal.ts";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import { jsonBody, parseInput } from "../http/validate.ts";
import { assembleVersions } from "../policy/assemble.ts";
import { approveVersion, rejectVersion } from "../policy/lifecycle.ts";
import { publishBehindLock } from "../policy/publish-lock.ts";
import { isPrivacyContact, loadSettings } from "../policy/settings.ts";
import { changeBase } from "../policy/submit.ts";
import { templateVariables } from "../policy/template.ts";
import { PLACEMENT_POSITIONS } from "../store/index.ts";
import type { PlacementRecord, PolicyVersionRow, Store } from "../store/index.ts";
import type { PlacementView, PolicyVersionDetail, VersionSection } from "./types.ts";

export type {
  PlacementView,
  PolicyVersionDetail,
  PreviousVersion,
  VersionSection,
} from "./types.ts";

/**
 * Valibot schema for a deployer or catalogue section and where it goes: the document, optionally
 * one app, locale and regions, and its place before or after the app's own sections.
 */
export const PlacementSchema = v.strictObject({
  document: DocumentSchema,
  text: v.pipe(v.string(), v.minLength(1), v.maxLength(200_000)),
  owner: v.exactOptional(v.picklist(["deployer", "catalogue"])),
  app: v.exactOptional(v.nullable(AppSlugSchema)),
  locale: v.exactOptional(v.nullable(LocaleSchema)),
  regions: v.exactOptional(v.nullable(v.pipe(v.array(RegionSchema), v.minLength(1)))),
  position: v.exactOptional(v.picklist(PLACEMENT_POSITIONS)),
  sort: v.exactOptional(v.pipe(v.number(), v.safeInteger())),
});

const AssembleSchema = v.strictObject({
  tier: TierSchema,
  effectiveAt: v.exactOptional(TimestampSchema),
});

const VersionQuerySchema = v.object({
  app: v.exactOptional(v.string()),
  state: v.exactOptional(PolicyVersionStateSchema),
  document: v.exactOptional(DocumentSchema),
});

async function placementViews(
  store: Store,
  placements: readonly PlacementRecord[],
): Promise<PlacementView[]> {
  const texts = new Map(
    (await store.getSections(placements.map((p) => p.hash))).map((s) => [s.hash, s.text]),
  );
  return placements.map((placement) => {
    const text = texts.get(placement.hash) ?? "";
    return { ...placement, text, variables: templateVariables(text) };
  });
}

async function savePlacement(
  c: Context<CoreEnv>,
  existing: PlacementRecord | null,
): Promise<PlacementView> {
  const input = parseInput(PlacementSchema, await jsonBody(c), "section");
  const now = toTimestamp(c.var.deps.now());
  const text = normalizeSectionText(input.text);
  const hash = await hashSection(text);
  const owner = input.owner ?? "deployer";
  await c.var.store.putSections([{ hash, text, owner, app: null, createdAt: now }]);
  const placement: PlacementRecord = {
    id: existing?.id ?? crypto.randomUUID(),
    owner,
    app: input.app ?? null,
    document: input.document,
    locale: input.locale ?? null,
    regions: input.regions ?? null,
    position: input.position ?? "after",
    sort: input.sort ?? 0,
    hash,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  await c.var.store.putPlacement(placement);
  return { ...placement, text, variables: templateVariables(text) };
}

async function sectionsOf(store: Store, hashes: readonly Hash[]): Promise<VersionSection[]> {
  const byHash = new Map(
    (await store.getSections(hashes)).map((section) => [section.hash, section]),
  );
  return hashes.flatMap((hash) => {
    const section = byHash.get(hash);
    return section
      ? [{ hash, text: section.text, owner: section.owner, source: section.source }]
      : [];
  });
}

/** The published version of the same document, locale and region that `row` replaces. */
async function previousOf(store: Store, row: PolicyVersionRow): Promise<PolicyVersionRow | null> {
  const published = (
    await store.listPolicyVersions(row.app, { document: row.version.document, state: "published" })
  ).filter(
    (other) =>
      other.version.locale === row.version.locale && other.version.region === row.version.region,
  );
  // The list is in the order the versions came into force.
  const own = published.findIndex((other) => other.id === row.id);
  return (own === -1 ? published.at(-1) : published[own - 1]) ?? null;
}

/** Reads a policy version with its texts. Null if there is none. */
export async function policyVersionDetail(
  store: Store,
  id: Hash,
): Promise<PolicyVersionDetail | null> {
  const row = await store.getPolicyVersion(id);
  if (!row) return null;
  const [sections, manifest, before] = await Promise.all([
    sectionsOf(store, row.version.sections),
    store.getManifest(row.version.manifest),
    previousOf(store, row),
  ]);
  const [previousSections, previousManifest] = before
    ? await Promise.all([
        sectionsOf(store, before.version.sections),
        before.version.manifest === row.version.manifest
          ? manifest
          : store.getManifest(before.version.manifest),
      ])
    : [[], null];
  const sameManifest = before !== null && before.version.manifest === row.version.manifest;
  return {
    ...row,
    sections,
    manifestInfo: manifest
      ? { commit: manifest.manifest.commit, tier: manifest.tier, minimumTier: manifest.minimumTier }
      : null,
    previous: before
      ? {
          id: before.id,
          effectiveAt: before.version.effectiveAt,
          publishedAt: before.publishedAt,
          sections: previousSections,
        }
      : null,
    reasons:
      manifest && !sameManifest
        ? computeMinimumTier(previousManifest?.manifest ?? null, manifest.manifest).reasons
        : [],
  };
}

/** Deployer sections; listing, inspecting, approving, rejecting and publishing policy versions. */
export function policyAdminRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  routes.get("/sections", async (c) =>
    c.json({ sections: await placementViews(c.var.store, await c.var.store.listPlacements()) }),
  );

  routes.post("/sections", async (c) => c.json({ section: await savePlacement(c, null) }, 201));

  routes.put("/sections/:id", async (c) => {
    const existing = await c.var.store.getPlacement(c.req.param("id"));
    if (!existing) throw new HttpProblem("not_found", { detail: "No such section." });
    return c.json({ section: await savePlacement(c, existing) });
  });

  routes.delete("/sections/:id", async (c) => {
    if (!(await c.var.store.deletePlacement(c.req.param("id")))) {
      throw new HttpProblem("not_found", { detail: "No such section." });
    }
    return c.body(null, 204);
  });

  // Deployer sections change without a manifest: this assembles new pending versions of the app's
  // documents from the manifest in force and the sections as they are now.
  // Assembling supersedes the versions that are pending, which amounts to rejecting them, and the
  // caller chooses the tier: both are the privacy contact's to decide.
  routes.post("/apps/:app/policy-versions", async (c) => {
    const app = c.req.param("app");
    const input = parseInput(AssembleSchema, await jsonBody(c), "request");
    if (!isPrivacyContact(await loadSettings(c.var.store), c.var.admin)) {
      throw forbidden(
        "not_privacy_contact",
        "Only the privacy contact creates policy versions from the dashboard.",
      );
    }
    const now = c.var.deps.now();
    const base = await changeBase(c.var.store, app, now);
    if (!base.manifest) {
      throw new HttpProblem("conflict", {
        detail: "The app has no manifest in force. Its first versions come from a submission.",
      });
    }
    const requested = input.effectiveAt === undefined ? now : timestampMs(input.effectiveAt);
    const rows = await assembleVersions(c.var.store, await loadSettings(c.var.store), {
      app,
      manifest: base.manifest.manifest,
      manifestHash: base.manifest.hash,
      tier: input.tier,
      changedPurposes: new Set(),
      effectiveAt: toTimestamp(Math.max(requested, base.notBefore)),
      now: toTimestamp(now),
    });
    return c.json({ policyVersions: rows }, 201);
  });

  routes.get("/policy-versions", async (c) => {
    const query = parseInput(VersionQuerySchema, c.req.query(), "query");
    const rows = await c.var.store.findPolicyVersions({
      ...(query.app === undefined ? {} : { app: query.app }),
      ...(query.state === undefined ? {} : { state: query.state }),
      ...(query.document === undefined ? {} : { document: query.document }),
    });
    return c.json({ policyVersions: rows });
  });

  routes.get("/policy-versions/:id", async (c) => {
    const id = parseInput(HashSchema, c.req.param("id"), "policy version ID");
    const detail = await policyVersionDetail(c.var.store, id);
    if (!detail) throw new HttpProblem("not_found", { detail: "No such policy version." });
    return c.json({ policyVersion: detail });
  });

  routes.post("/policy-versions/:id/approve", async (c) => {
    const id = parseInput(HashSchema, c.req.param("id"), "policy version ID");
    const row = await approveVersion(c.var.store, id, c.var.admin, c.var.deps.now());
    return c.json({ policyVersion: row });
  });

  routes.post("/policy-versions/:id/reject", async (c) => {
    const id = parseInput(HashSchema, c.req.param("id"), "policy version ID");
    const row = await rejectVersion(c.var.store, id, c.var.admin, c.var.deps.now());
    return c.json({ policyVersion: row });
  });

  // The scheduled job does this every few minutes; an administrator need not wait for it.
  routes.post("/publish", async (c) =>
    c.json({ published: await publishBehindLock(c.env, c.var.deps.now()) }),
  );

  return routes;
}
