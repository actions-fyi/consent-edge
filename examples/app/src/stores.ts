/**
 * The shop's stores of labelled data. Each column says which declaration of PRIVACY.md its data
 * belongs to. The SDK deletes and expires by this, so the app has no deletion code of its own.
 */
import { integer, table, text } from "@consentedge/sdk";

/** Who is signed in: one row per session cookie. */
export const sessions = table("DB", "sessions", {
  subject: { column: "user_id", kind: "person" },
  age: { account: { column: "created_at", unit: "ms" } },
  columns: {
    token: text("account", "not null"),
    user_id: text("account", "not null"),
    organisation: text("account"),
    representative: integer("account", "not null"),
    created_at: integer("account", "not null"),
  },
});

/** The pages a signed-in customer opened. */
export const pageViews = table("DB", "page_views", {
  subject: { column: "user_id", kind: "person" },
  age: { analytics: { column: "seen_at", unit: "ms" } },
  columns: {
    user_id: text("analytics", "not null"),
    path: text("analytics"),
    seen_at: integer("analytics", "not null"),
  },
});

/** The members of the loyalty programme. */
export const members = table("DB", "loyalty_members", {
  subject: { column: "user_id", kind: "person" },
  columns: {
    user_id: text("loyalty", "not null"),
    since: integer("loyalty", "not null"),
  },
});

/** The wish list an organisation's members share. */
export const wishlist = table("DB", "team_wishlist", {
  subject: { column: "org_id", kind: "organisation" },
  columns: {
    org_id: text("team", "not null"),
    item: text("team"),
  },
});

/** The orders a customer placed in the account area. */
export const orders = table("DB", "orders", {
  subject: { column: "user_id", kind: "person" },
  columns: {
    user_id: text("orders", "not null"),
    item: text("orders", "not null"),
    placed_at: integer("orders", "not null"),
  },
});

/** Every store, for the `stores` option. */
export const stores = [sessions, pageViews, members, wishlist, orders];
