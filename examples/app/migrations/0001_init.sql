-- The shop's own tables. The SDK keeps its tables beside them, under the prefix consentedge_.
CREATE TABLE sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  organisation TEXT,
  representative INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE TABLE page_views (user_id TEXT NOT NULL, path TEXT, seen_at INTEGER NOT NULL);
CREATE TABLE loyalty_members (user_id TEXT PRIMARY KEY, since INTEGER NOT NULL);
CREATE TABLE team_wishlist (org_id TEXT NOT NULL, item TEXT);
