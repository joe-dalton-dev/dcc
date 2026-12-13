-- Migration 0005: characters not yet in a game (spec U4-AC1). A character is a DCC5. code kept under its owner's
-- email (the signed-in Access email, lower-cased); `placing` is the party id it is being placed in (U4-AC3), or NULL.
-- Additive only (H7-AC5): no DROP, no RENAME, no ALTER ... DROP, so a Worker one release older still runs on this
-- schema (rollback stays safe). Ships empty: no rows are inserted.

CREATE TABLE IF NOT EXISTS characters (
  id TEXT PRIMARY KEY,
  owner_email TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  placing TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS characters_owner ON characters(owner_email);
