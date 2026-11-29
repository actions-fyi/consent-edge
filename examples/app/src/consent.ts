/**
 * The shop's consentedge setup: one SDK instance per isolate, with the callbacks through which
 * the SDK reaches the shop's own data.
 *
 * The SDK never touches the shop's tables. It knows from the manifest which stores exist and
 * which purposes each data item is kept for, and it calls back when data has to go or to be
 * handed out:
 *
 * - `deletion`: a customer withdrew consent or objected. Delete what is kept only for that
 *   purpose.
 * - `retention`: the scheduled sweep. Delete what is older than the purpose's declared retention.
 * - `stores`: a data-subject request. Export or erase a subject's data, store by store.
 * - `deliverExport`: where a finished export goes and how it is downloaded.
 */
import {
  createConsentedge,
  type Consentedge,
  type ExportBundle,
  type ExportDownload,
} from "@consentedge/sdk";
import generated from "./consentedge.generated.ts";
import { ensureSchema, personData, teamNotes } from "./data.ts";

/** The app's slug, as declared in `privacy/consentedge.yaml` and registered at core. */
export const APP = generated.manifest.app;

/** The purposes and features the routes name. They are declared under `privacy/`. */
export const PURPOSE = {
  account: `${APP}/account`,
  newsletter: `${APP}/newsletter`,
  usageStats: `${APP}/usage-stats`,
  teamNotes: `${APP}/team-notes`,
} as const;

/** Where the shop mounts the endpoints core calls. The base URL registered at core ends here. */
export const CONSENTEDGE_PATH = "/consentedge";

/** How long the download link of an export works. */
const EXPORT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const instances = new WeakMap<D1Database, Consentedge>();

/** The SDK for this isolate. Creating it does no I/O. */
export function consent(env: Env): Consentedge {
  const existing = instances.get(env.DB);
  if (existing) return existing;
  const db = env.DB;

  async function deliverExport(bundle: ExportBundle): Promise<ExportDownload> {
    await ensureSchema(db);
    // A random key in the link is the only thing that opens the export.
    const key = crypto.randomUUID().replaceAll("-", "");
    const expiresAt = new Date(Date.now() + EXPORT_TTL_MS).toISOString();
    await db
      .prepare(
        `INSERT INTO exports (request, key, body, expires_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (request) DO UPDATE SET key = ?2, body = ?3, expires_at = ?4`,
      )
      .bind(bundle.request, key, JSON.stringify(bundle), expiresAt)
      .run();
    const url = new URL(`/exports/${bundle.request}`, env.PUBLIC_URL);
    url.searchParams.set("key", key);
    return { url: url.href, expiresAt };
  }

  /** Runs one statement against a table of the shop, once the tables exist. */
  async function run(sql: string, ...values: unknown[]): Promise<void> {
    await ensureSchema(db);
    await db
      .prepare(sql)
      .bind(...values)
      .run();
  }

  const instance = createConsentedge({
    generated,
    app: APP,
    coreUrl: env.CORE_URL,
    signingKey: env.APP_SIGNING_KEY,
    db,

    deletion: {
      // Withdrawn consent: the topics were kept for the newsletter alone.
      [PURPOSE.newsletter]: ({ subject }) =>
        run("DELETE FROM newsletter WHERE user_id = ?", subject),
      // An objection: the page views were kept for the statistics alone.
      [PURPOSE.usageStats]: ({ subject }) =>
        run("DELETE FROM page_views WHERE user_id = ?", subject),
    },

    retention: {
      [PURPOSE.account]: ({ olderThan }) =>
        run("DELETE FROM accounts WHERE updated_at < ?", olderThan),
      [PURPOSE.newsletter]: ({ olderThan }) =>
        run("DELETE FROM newsletter WHERE updated_at < ?", olderThan),
      [PURPOSE.usageStats]: ({ olderThan }) =>
        run("DELETE FROM page_views WHERE viewed_at < ?", olderThan),
      [PURPOSE.teamNotes]: ({ olderThan }) =>
        run("DELETE FROM team_notes WHERE written_at < ?", olderThan),
    },

    // One entry per store in privacy/stores.yaml. Each table serves one purpose, so erasing one
    // purpose's data and erasing everything are the same statement per store; the SDK calls only
    // the stores that hold data of the purpose in question.
    stores: {
      "d1:accounts": {
        export: async ({ subject }) => (await personData(db, subject))["d1:accounts"],
        erase: async ({ subject }) => {
          await run("DELETE FROM accounts WHERE user_id = ?", subject);
          await run("DELETE FROM sessions WHERE user_id = ?", subject);
        },
      },
      "d1:newsletter": {
        export: async ({ subject }) => (await personData(db, subject))["d1:newsletter"],
        erase: ({ subject }) => run("DELETE FROM newsletter WHERE user_id = ?", subject),
      },
      "d1:page_views": {
        export: async ({ subject }) => (await personData(db, subject))["d1:page_views"],
        erase: ({ subject }) => run("DELETE FROM page_views WHERE user_id = ?", subject),
      },
      "d1:team_notes": {
        export: ({ subject }) => teamNotes(db, subject),
        erase: ({ subject }) => run("DELETE FROM team_notes WHERE org_id = ?", subject),
      },
    },

    deliverExport,
    // Failures of background work. The SDK logs nothing itself; the area is safe to log, the
    // error may name a subject, so it is not.
    // oxlint-disable-next-line no-console
    onError: ({ area }) => console.warn(`consentedge: ${area} failed`),
  });
  instances.set(db, instance);
  return instance;
}
