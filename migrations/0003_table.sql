-- Migration 0003: the table app's columns and indexes (spec H "Interfaces", H7-AC5). Additive only: no DROP, no
-- RENAME, no ALTER ... DROP, so a Worker one release older still runs on this schema (rollback stays safe).
-- Needs the baseline tables from 0001_baseline.sql (workstream L): users, parties and party_members, which already
-- exist in dcc-table and dcc-staging (schema v2, made by hand). New columns are nullable, so existing rows stay valid.

ALTER TABLE users ADD COLUMN last_seen_at TEXT;

ALTER TABLE parties ADD COLUMN owner_email TEXT REFERENCES users(email) ON DELETE SET NULL;

ALTER TABLE parties ADD COLUMN updated_at TEXT;

ALTER TABLE party_members ADD COLUMN added_at TEXT;

CREATE INDEX IF NOT EXISTS party_members_email ON party_members(email);

CREATE INDEX IF NOT EXISTS parties_owner_email ON parties(owner_email);
