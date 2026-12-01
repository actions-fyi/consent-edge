-- The orders of the account area.
CREATE TABLE orders (user_id TEXT NOT NULL, item TEXT NOT NULL, placed_at INTEGER NOT NULL);
CREATE INDEX orders_user ON orders (user_id);
