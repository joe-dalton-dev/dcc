-- Schema v2: the hand-made baseline already in dcc-table and dcc-staging (spec L "Migrations", L1-AC10).
-- Every statement is IF NOT EXISTS, so applying this to a database that already has schema v2 changes nothing.
-- No rows are inserted.

CREATE TABLE IF NOT EXISTS users (email TEXT PRIMARY KEY, display_name TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE IF NOT EXISTS parties (id TEXT PRIMARY KEY, name TEXT NOT NULL, floor INTEGER NOT NULL DEFAULT 1 CHECK (floor >= 1), created_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE IF NOT EXISTS party_members (party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE, email TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE, role TEXT NOT NULL CHECK (role IN ('gm','player')), PRIMARY KEY (party_id, email));

CREATE TABLE IF NOT EXISTS crawlers (id TEXT PRIMARY KEY, party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE, owner_email TEXT REFERENCES users(email) ON DELETE SET NULL, name TEXT NOT NULL, crawler_no TEXT, data TEXT NOT NULL CHECK (json_valid(data)), updated_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE (party_id, name, crawler_no));

CREATE INDEX IF NOT EXISTS crawlers_party ON crawlers(party_id);

CREATE TABLE IF NOT EXISTS monsters (id TEXT PRIMARY KEY, name TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('book','gm')), kind TEXT NOT NULL CHECK (kind IN ('mob','elite','boss','rival','npc')), level INTEGER, data TEXT NOT NULL CHECK (json_valid(data)), created_by TEXT REFERENCES users(email) ON DELETE SET NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, name TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('book','gm')), kind TEXT NOT NULL CHECK (kind IN ('weapon','armour','accessory','consumable','scroll','gear')), tier TEXT CHECK (tier IN ('bronze','silver','gold','platinum','legendary','celestial')), data TEXT NOT NULL CHECK (json_valid(data)), created_by TEXT REFERENCES users(email) ON DELETE SET NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE IF NOT EXISTS encounters (id TEXT PRIMARY KEY, party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE, name TEXT NOT NULL, threat TEXT CHECK (threat IN ('weak','moderate','strong','overwhelming')), status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready','in_play','done')), data TEXT NOT NULL CHECK (json_valid(data)), updated_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE INDEX IF NOT EXISTS encounters_party ON encounters(party_id);

CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL DEFAULT (datetime('now')), party_id TEXT, actor_email TEXT, action TEXT NOT NULL, detail TEXT CHECK (detail IS NULL OR json_valid(detail)));

CREATE INDEX IF NOT EXISTS audit_party_at ON audit_log(party_id, at);

CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE IF NOT EXISTS party_state (party_id TEXT PRIMARY KEY REFERENCES parties(id) ON DELETE CASCADE, version INTEGER NOT NULL DEFAULT 0, in_combat INTEGER NOT NULL DEFAULT 0 CHECK (in_combat IN (0,1)), round INTEGER NOT NULL DEFAULT 0, step INTEGER CHECK (step IS NULL OR step BETWEEN 1 AND 5), encounter_id TEXT REFERENCES encounters(id) ON DELETE SET NULL, state TEXT NOT NULL CHECK (json_valid(state)), updated_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE IF NOT EXISTS roll_log (id INTEGER PRIMARY KEY AUTOINCREMENT, party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE, crawler_id TEXT REFERENCES crawlers(id) ON DELETE SET NULL, at TEXT NOT NULL DEFAULT (datetime('now')), entry TEXT NOT NULL CHECK (json_valid(entry)));

CREATE INDEX IF NOT EXISTS roll_log_party_at ON roll_log(party_id, at);
