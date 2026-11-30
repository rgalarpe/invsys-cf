import { Hono } from 'hono';
import auth from './auth.js';
import products, { categories } from './products.js';
import voidRequests from './void-requests.js';
import adminUsers from './admin-users.js';
import dashboard from './dashboard.js';
import { requireAuth, requireAdmin } from './middleware.js';
import { cleanup } from './lib/cleanup.js';
import { runSimulation, SIM } from './lib/simulate.js';
import {
  claimManualRun, finishRun, releaseRun, manualRunsToday, runInfo, cronAlreadyRan, recordCronRun,
} from './lib/sim-runs.js';

const app = new Hono();

app.get('/api/health', async (c) => {
  const row = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM products').first();
  return c.json({ ok: true, products: row.n });
});

app.route('/api/auth', auth);
app.route('/api/products', products);
app.route('/api/categories', categories);
app.route('/api/void-requests', voidRequests);
app.route('/api/admin/users', adminUsers);
app.route('/api/admin/dashboard', dashboard);

// Manual trigger for the same cleanup the cron runs (admin only)
app.post('/api/admin/maintenance/cleanup', requireAuth, requireAdmin, async (c) => {
  return c.json(await cleanup(c.env.DB));
});

// Mock-activity job: how many manual runs are left today (admin only)
app.get('/api/admin/maintenance/simulate', requireAuth, requireAdmin, async (c) => {
  const now = Date.now();
  const used = await manualRunsToday(c.env.DB, now);
  return c.json(runInfo(used, SIM.maxManualPerDay, now));
});

// Run the mock-activity job once for the last 24 hours (admin only, limited per day)
app.post('/api/admin/maintenance/simulate', requireAuth, requireAdmin, async (c) => {
  const db = c.env.DB;
  const now = Date.now();
  const limit = SIM.maxManualPerDay;

  const runId = await claimManualRun(db, { nowMs: now, userId: c.get('user').id, limit });
  if (!runId) {
    return c.json(
      {
        error: `Daily limit reached (${limit} manual runs per day). It resets at midnight UTC.`,
        ...runInfo(limit, limit, now),
      },
      429
    );
  }
  try {
    const run = await runSimulation(db, { endMs: now });
    await finishRun(db, runId, run);
    const used = await manualRunsToday(db, now);
    return c.json({ run, ...runInfo(used, limit, now) });
  } catch (e) {
    await releaseRun(db, runId); // a failed run doesn't use up a slot
    throw e;
  }
});

export default {
  fetch: app.fetch,

  // Runs on the cron schedule in wrangler.jsonc
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(
      (async () => {
        const c = await cleanup(env.DB);
        console.log(`cleanup ok: ${c.sessions} expired sessions, ${c.login_attempts} old login attempts removed`);

        if (env.MOCK_CRON !== 'on') {
          console.log('mock activity is off (MOCK_CRON is not "on")');
          return;
        }
        const at = controller.scheduledTime;
        if (await cronAlreadyRan(env.DB, at, SIM.intervalHours)) {
          console.log('mock activity: already ran for this period, skipping');
          return;
        }
        const r = await runSimulation(env.DB, { endMs: at });
        await recordCronRun(env.DB, at, r);
        console.log(`mock activity: ${JSON.stringify(r)}`);
      })().catch((e) => console.error('scheduled job failed:', e?.message || e))
    );
  },
};