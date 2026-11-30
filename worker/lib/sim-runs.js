// Limits on how often the mock-activity job may run. Every run is recorded in sim_runs.

const HOUR = 3600000;
const DAY = 24 * HOUR;
const fmt = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
export const startOfUtcDay = (ms) => Math.floor(ms / DAY) * DAY;

// What the dashboard button needs to know
export function runInfo(used, limit, nowMs) {
  return {
    limit,
    used,
    remaining: Math.max(0, limit - used),
    resets_at: new Date(startOfUtcDay(nowMs) + DAY).toISOString(),
  };
}

export async function manualRunsToday(db, nowMs) {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM sim_runs WHERE source = 'manual' AND ran_at >= ?1`)
    .bind(fmt(startOfUtcDay(nowMs)))
    .first();
  return row.n;
}

// Claims one of today's manual slots in a single statement, so two clicks at the same moment
// can't both slip past the limit. Returns the run id, or null when none are left.
export async function claimManualRun(db, { nowMs, userId, limit }) {
  const row = await db
    .prepare(
      `INSERT INTO sim_runs (ran_at, source, user_id)
       SELECT ?1, 'manual', ?2
        WHERE (SELECT COUNT(*) FROM sim_runs WHERE source = 'manual' AND ran_at >= ?3) < ?4
       RETURNING id`
    )
    .bind(fmt(nowMs), userId, fmt(startOfUtcDay(nowMs)), limit)
    .first();
  return row ? row.id : null;
}

// A run that failed gives its slot back
export async function releaseRun(db, id) {
  await db.prepare('DELETE FROM sim_runs WHERE id = ?1').bind(id).run();
}

export async function finishRun(db, id, s) {
  await db
    .prepare(
      `UPDATE sim_runs SET sold_events = ?2, restocks = ?3, large_orders = ?4, void_created = ?5 WHERE id = ?1`
    )
    .bind(id, s.sold_events || 0, s.restocks || 0, s.large_orders || 0, s.void_created || 0)
    .run();
}

// The scheduled job skips itself if it already ran for this period (e.g. a retried trigger)
export async function cronAlreadyRan(db, atMs, intervalHours) {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM sim_runs WHERE source = 'cron' AND ran_at >= ?1`)
    .bind(fmt(atMs - 0.9 * intervalHours * HOUR))
    .first();
  return row.n > 0;
}

export async function recordCronRun(db, atMs, s) {
  await db
    .prepare(
      `INSERT INTO sim_runs (ran_at, source, sold_events, restocks, large_orders, void_created)
       VALUES (?1, 'cron', ?2, ?3, ?4, ?5)`
    )
    .bind(fmt(atMs), s.sold_events || 0, s.restocks || 0, s.large_orders || 0, s.void_created || 0)
    .run();
}