-- The GM library (spec L "D1 tables", L1-AC10): replaces the empty schema v2 monsters, items and encounters tables
-- (empty on dcc-table and dcc-staging, checked 11 Dec 2026) and adds loot_tables. Every row belongs to one owner,
-- the signed-in GM's Access email. The full record is the validated JSON in `data`; the other columns are copies
-- for listing and checks. `version` is the optimistic-concurrency counter. Ships empty: no rows are inserted.
--
-- party_state.encounter_id references encounters(id) by name, so it points at the new table once it exists again.
-- Foreign keys are checked at the end of the migration's transaction, not at the DROP.
PRAGMA defer_foreign_keys = on;

DROP TABLE IF EXISTS monsters;
DROP TABLE IF EXISTS items;
-- Its index encounters_party goes with it. The new party_id is optional and no store query reads by it, so no
-- party index is recreated here; a later migration can add one with the query that needs it.
DROP TABLE IF EXISTS encounters;

CREATE TABLE monsters (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('mob','elite','boss','rival','npc')),
  level INTEGER NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX monsters_owner_updated ON monsters(owner, updated_at);

CREATE TABLE items (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('weapon','armour','accessory','consumable','scroll','gear')),
  tier TEXT NOT NULL CHECK (tier IN ('bronze','silver','gold','platinum','legendary','celestial')),
  data TEXT NOT NULL CHECK (json_valid(data)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX items_owner_updated ON items(owner, updated_at);

CREATE TABLE encounters (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  party_id TEXT,
  name TEXT NOT NULL,
  threat TEXT NOT NULL CHECK (threat IN ('weak','moderate','strong','overwhelming')),
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready','in_play','done')),
  data TEXT NOT NULL CHECK (json_valid(data)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX encounters_owner_updated ON encounters(owner, updated_at);

CREATE TABLE loot_tables (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT '' CHECK (tier IN ('','bronze','silver','gold','platinum','legendary','celestial')),
  data TEXT NOT NULL CHECK (json_valid(data)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX loot_tables_owner_updated ON loot_tables(owner, updated_at);
