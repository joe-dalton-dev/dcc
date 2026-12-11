-- Migration 0004: an index for the table app's member-change rate (spec H2-AC5: a GM makes at most 60 member
-- changes an hour, counted from its own audit_log rows by actor_email and time). Additive only (H7-AC5): no DROP, no
-- RENAME, no ALTER ... DROP, so a Worker one release older still runs on this schema (rollback stays safe).

CREATE INDEX IF NOT EXISTS audit_actor_at ON audit_log(actor_email, at);
