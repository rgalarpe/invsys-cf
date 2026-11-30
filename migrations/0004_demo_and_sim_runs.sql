-- Migration number: 0004 	 2026-11-29T04:33:09.648Z
-- Demo sessions are marked, so the API can restrict what they may do.
ALTER TABLE sessions ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0;

-- One row per run of the mock-activity job, used to enforce daily limits.
CREATE TABLE sim_runs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ran_at       TEXT NOT NULL,                       -- UTC "YYYY-MM-DD HH:MM:SS"
  source       TEXT NOT NULL CHECK (source IN ('cron','manual')),
  user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  sold_events  INTEGER NOT NULL DEFAULT 0,
  restocks     INTEGER NOT NULL DEFAULT 0,
  large_orders INTEGER NOT NULL DEFAULT 0,
  void_created INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_sim_runs_source_time ON sim_runs(source, ran_at);