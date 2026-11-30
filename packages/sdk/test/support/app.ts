/**
 * The test app: stores, declaration code and features of a small Worker that uses the SDK the
 * way an app does. The tests run their own code inside its `fetch` handler.
 */
import * as v from "valibot";
import {
  declaration,
  integer,
  kv,
  label,
  open,
  outbound,
  queue,
  r2,
  table,
  text,
  type Features,
  type Labelled,
  type StepResult,
} from "../../src/index.ts";

/** An edition of the newsletter: public data. */
export const EditionSchema = v.object({ title: v.string() });
export type Edition = v.InferOutput<typeof EditionSchema>;

/** A newsletter for one person. */
export const DraftSchema = v.object({ to: v.string(), subject: v.string() });
export type Draft = v.InferOutput<typeof DraftSchema>;

export const users = table("DB", "users", {
  subject: { column: "id", kind: "person" },
  age: {
    account: { column: "created_at", unit: "ms" },
    newsletter: { column: "digest_since", unit: "ms" },
  },
  columns: {
    id: text("account", "not null"),
    email: text("account"),
    locale: text("account"),
    created_at: integer("account", "not null"),
    digest_day: text("newsletter"),
    digest_since: integer("newsletter"),
  },
});

export const drafts = table("DB", "drafts", {
  subject: { column: "user_id", kind: "person" },
  age: { newsletter: { column: "created_at", unit: "s" } },
  columns: {
    user_id: text("newsletter", "not null"),
    subject_line: text("newsletter"),
    created_at: integer("newsletter", "not null"),
  },
});

export const pageViews = table("DB", "page_views", {
  subject: { column: "user_id", kind: "person" },
  age: { "performance-tracking": { column: "seen_at", unit: "iso" } },
  columns: {
    user_id: text("performance-tracking", "not null"),
    path: text("performance-tracking"),
    seen_at: text("performance-tracking", "not null"),
  },
});

export const teamMembers = table("DB", "team_members", {
  subject: { column: "org_id", kind: "organisation" },
  columns: {
    org_id: text("team-directory", "not null"),
    member: text("team-directory"),
  },
});

export const editions = kv("CACHE", {
  declaration: "catalogue",
  prefix: "edition:",
  subject: null,
  schema: EditionSchema,
});

export const previews = kv("CACHE", {
  declaration: "newsletter",
  prefix: "preview:",
  subject: "person",
  schema: DraftSchema,
});

/** What depends on the page statistics: derived from them, and kept under its own declaration. */
export const habits = kv("CACHE", {
  declaration: "reading-habits",
  prefix: "habits:",
  subject: "person",
  schema: v.object({ top: v.string() }),
});

export const avatars = r2("FILES", {
  declaration: "account",
  prefix: "avatar/",
  subject: "person",
});

export const jobs = queue("JOBS", { declaration: "newsletter", schema: DraftSchema });

export const stores = [
  users,
  drafts,
  pageViews,
  teamMembers,
  editions,
  previews,
  habits,
  avatars,
  jobs,
];

export const features = {
  digest: ["newsletter"],
  insights: ["newsletter", "performance-tracking"],
  directory: ["team-directory"],
} as const satisfies Features;

declare module "@consentedge/sdk" {
  interface Register {
    features: typeof features;
  }
}

/** The SQL that creates the app's own tables. */
export const APP_TABLES = [
  `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT, locale TEXT,
     created_at INTEGER NOT NULL, digest_day TEXT, digest_since INTEGER)`,
  `CREATE TABLE IF NOT EXISTS drafts (user_id TEXT NOT NULL, subject_line TEXT,
     created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS page_views (user_id TEXT NOT NULL, path TEXT, seen_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS team_members (org_id TEXT NOT NULL, member TEXT)`,
  `CREATE TABLE IF NOT EXISTS delivered (recipient TEXT NOT NULL, status TEXT NOT NULL)`,
];

/** How often the body of `compose` ran. */
export const runs = { compose: 0, deliver: 0, track: 0 };

/** A plain function tied to a declaration: written with plain parameters. */
export const compose = declaration("newsletter")((
  user: { email: string | null; locale: string | null },
  edition: Edition,
): Draft => {
  runs.compose++;
  const greeting = user.locale?.startsWith("de") ? "Neu" : "New";
  return { to: user.email ?? "", subject: `${greeting}: ${edition.title}` };
});

/** Declaration code that measures: an optional declaration limited to some jurisdictions. */
export const track = declaration("performance-tracking")((path: string) => {
  runs.track++;
  return { path };
});

/** A class whose member is tied to a declaration with the decorator. */
export class Mailer {
  readonly url = "https://mailer.example/send";

  @declaration("newsletter")
  async deliver(
    draft: Labelled<Draft, "newsletter" | "account" | "catalogue">,
  ): StepResult<number, "newsletter" | "account" | "catalogue"> {
    runs.deliver++;
    const response = await outbound(this.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(open(draft)),
    });
    return label(response.status);
  }
}
