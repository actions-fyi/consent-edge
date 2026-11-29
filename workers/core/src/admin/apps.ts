/**
 * Apps and the purposes the deployment enables (architecture: `apps`; protocol §8: "the
 * deployment has the purpose enabled").
 */
import { AppSlugSchema, parsePurpose, PurposeIdSchema, toTimestamp } from "@consentedge/schema";
import type { CiTrustRule } from "@consentedge/schema";
import { Hono } from "hono";
import * as v from "valibot";
import { isAcceptableJwksUrl } from "../auth/jwks-cache.ts";
import type { CoreEnv } from "../env.ts";
import { HttpProblem } from "../http/problem.ts";
import { jsonBody, parseInput } from "../http/validate.ts";
import type { Store } from "../store/index.ts";
import { enqueueWebhook } from "../webhooks/messages.ts";
import type { PurposeView } from "./types.ts";

export type { PurposeView } from "./types.ts";

const acceptableUrl = v.pipe(
  v.string(),
  v.maxLength(2000),
  v.check(isAcceptableJwksUrl, "Expected an https URL"),
);

/**
 * Valibot schema for the body of `PUT /admin/api/apps/:app`: where the app publishes its keys,
 * the base URL of the endpoints it implements, and who may submit its manifests from CI.
 */
export const AppSchema = v.strictObject({
  jwksUrl: acceptableUrl,
  baseUrl: v.exactOptional(v.nullable(acceptableUrl)),
  ciTrust: v.exactOptional(
    v.pipe(
      v.array(
        v.strictObject({
          repository: v.pipe(v.string(), v.regex(/^[^/\s]+\/[^/\s]+$/, "Expected owner/name")),
          ref: v.pipe(
            v.string(),
            v.regex(/^refs\/\S+$/, "Expected a full ref, e.g. refs/heads/main"),
          ),
          environment: v.exactOptional(v.pipe(v.string(), v.minLength(1), v.maxLength(255))),
          // GitHub's numeric IDs: a name can be registered again by someone else, an ID cannot.
          repositoryId: v.exactOptional(
            v.pipe(v.string(), v.regex(/^\d{1,20}$/, "Expected an ID")),
          ),
          ownerId: v.exactOptional(v.pipe(v.string(), v.regex(/^\d{1,20}$/, "Expected an ID"))),
        }),
      ),
      v.maxLength(20),
    ),
  ),
});

type TrustRuleInput = NonNullable<v.InferOutput<typeof AppSchema>["ciTrust"]>[number];

/** A validated trust rule without members that are `undefined`. */
function toTrustRule(rule: TrustRuleInput): CiTrustRule {
  const trust: CiTrustRule = { repository: rule.repository, ref: rule.ref };
  if (rule.environment !== undefined) trust.environment = rule.environment;
  if (rule.repositoryId !== undefined) trust.repositoryId = rule.repositoryId;
  if (rule.ownerId !== undefined) trust.ownerId = rule.ownerId;
  return trust;
}

const PurposeSettingSchema = v.strictObject({ purpose: PurposeIdSchema, enabled: v.boolean() });

/** The purposes of the published manifests of the given apps, with their settings. */
export async function purposeViews(store: Store, apps: readonly string[]): Promise<PurposeView[]> {
  const views: PurposeView[] = [];
  for (const app of apps) {
    const record = await store.getPublishedManifest(app);
    if (!record) continue;
    const settings = new Map(
      (await store.purposeSettings(record.manifest.purposes.map((p) => p.id))).map((s) => [
        s.purpose,
        s,
      ]),
    );
    for (const purpose of record.manifest.purposes) {
      const setting = settings.get(purpose.id);
      views.push({
        app,
        purpose: purpose.id,
        instrument: purpose.instrument,
        class: purpose.class,
        owner: purpose.owner,
        optional: purpose.optional,
        revision: purpose.revision,
        enabled: setting?.enabled ?? false,
        updatedAt: setting?.updatedAt ?? null,
      });
    }
  }
  return views;
}

/** Apps (list, read, create or replace, remove) and purpose settings. */
export function appAdminRoutes(): Hono<CoreEnv> {
  const routes = new Hono<CoreEnv>();

  routes.get("/apps", async (c) => c.json({ apps: await c.var.store.listApps() }));

  routes.get("/apps/:app", async (c) => {
    const app = await c.var.store.getApp(c.req.param("app"));
    if (!app) throw new HttpProblem("not_found", { detail: "No such app." });
    const manifest = await c.var.store.getPublishedManifest(app.id);
    return c.json({
      app,
      manifest: manifest ? { hash: manifest.hash, publishedAt: manifest.publishedAt } : null,
    });
  });

  routes.put("/apps/:app", async (c) => {
    const id = parseInput(AppSlugSchema, c.req.param("app"), "app slug");
    const input = parseInput(AppSchema, await jsonBody(c), "app");
    const existed = (await c.var.store.getApp(id)) !== null;
    const app = await c.var.store.putApp(
      {
        id,
        jwksUrl: input.jwksUrl,
        baseUrl: input.baseUrl ?? null,
        ciTrust: (input.ciTrust ?? []).map(toTrustRule),
      },
      toTimestamp(c.var.deps.now()),
    );
    return c.json({ app }, existed ? 200 : 201);
  });

  // An app with records keeps its registration: whoever registered the slug again, with another
  // key set, would read the earlier app's subjects and events.
  routes.delete("/apps/:app", async (c) => {
    const id = c.req.param("app");
    if ((await c.var.store.getApp(id)) !== null && (await c.var.store.appHasRecords(id))) {
      throw new HttpProblem("conflict", {
        detail: "The app has records. Its registration is kept, so that its slug is not reused.",
        extensions: { code: "app_has_records" },
      });
    }
    if (!(await c.var.store.deleteApp(id))) {
      throw new HttpProblem("not_found", { detail: "No such app." });
    }
    return c.body(null, 204);
  });

  routes.get("/purposes", async (c) => {
    const app = c.req.query("app");
    const apps = app === undefined ? (await c.var.store.listApps()).map((a) => a.id) : [app];
    return c.json({ purposes: await purposeViews(c.var.store, apps) });
  });

  routes.put("/purposes", async (c) => {
    const input = parseInput(PurposeSettingSchema, await jsonBody(c), "purpose setting");
    const now = toTimestamp(c.var.deps.now());
    await c.var.store.setPurposeEnabled(input.purpose, input.enabled, now);
    // The app decides from its own copy of the deployment's switches: tell it to fetch them
    // now, so that a purpose switched off stops there too. A poke that is lost is caught up by
    // the app's next scheduled sync.
    const owner = parsePurpose(input.purpose);
    const apps =
      owner && !owner.catalogue ? [owner.app] : (await c.var.store.listApps()).map((app) => app.id);
    for (const app of apps) {
      try {
        await enqueueWebhook(
          c.env.WEBHOOK_QUEUE,
          app,
          { type: "sync.poke", subjects: [] },
          c.var.config.origin,
        );
      } catch {
        // The setting is stored; the app's scheduled sync brings it.
      }
    }
    return c.json({ purpose: input.purpose, enabled: input.enabled, updatedAt: now });
  });

  return routes;
}
