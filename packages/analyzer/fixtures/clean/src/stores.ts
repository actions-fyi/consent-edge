/** The stores of the fixture app: each says which declaration its data belongs to. */
import { integer, kv, queue, table, text } from "@consentedge/sdk";

export const users = table("DB", "users", {
  subject: { column: "id", kind: "person" },
  age: { account: { column: "created_at", unit: "ms" } },
  columns: {
    id: text("account", "not null"),
    email: text("account"),
    created_at: integer("account", "not null"),
    digest_day: text("newsletter"),
  },
});

export const pageViews = table("DB", "page_views", {
  subject: { column: "user_id", kind: "person" },
  age: { "performance-tracking": { column: "seen_at", unit: "ms" } },
  columns: {
    user_id: text("performance-tracking", "not null"),
    path: text("performance-tracking"),
    seen_at: integer("performance-tracking", "not null"),
  },
});

export const editions = kv("CACHE", {
  declaration: "catalogue",
  prefix: "edition:",
  subject: null,
});

export const jobs = queue("JOBS", { declaration: "newsletter" });
