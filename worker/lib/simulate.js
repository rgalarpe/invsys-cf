// Mock activity for the demo: sales, restocks and void requests, generated on a schedule.
//
// Each run simulates ONE time window (SIM.intervalHours long, ending at `endMs`).
// It reads the current stock, decides what "would have happened", and writes it
// through the same ledger the app uses, so
//   products.quantity = Σ(create + restock) − Σ(sold) − Σ(approved void)
// keeps holding.
//
// How low and out-of-stock items come about:
//  1. Restocking is NOT instant. Once an item is at or below its reorder point, a delivery
//     arrives at a random time (each item has its own average lead time). If demand is faster
//     than the delivery, the item runs low and sometimes out.
//  2. Safety net: if fewer than SIM.minOut items are out of stock, or fewer than SIM.minLow are
//     low, a "Large order" empties (or draws down) an item that is already below its reorder
//     point. It never touches a freshly restocked item.

import { LOW_STOCK_THRESHOLD } from './constants.js';
import { insertVoidRequest, approveRequest } from './void.js';

export const SIM = {
  intervalHours: 24, // must match the cron schedule ("0 16 * * *" = once a day; use 3 for "0 */3 * * *")
  activeStartHour: 2, // sales happen between these UTC hours
  activeEndHour: 12,

  // How much activity ONE run adds (kept deliberately small: noticeable, not noisy)
  maxSalesPerRun: 7, // at most this many products sell per full-day run
  demandScale: 0.5, // fraction of a product's usual daily demand that one sale represents
  maxRestocksPerRun: 2,
  maxBulkPerRun: 2, // safety-net "Large order" sales per run
  voidChance: 0.4, // chance per run of one new void request
  maxPending: 6, // stop creating void requests while this many wait for review
  autoResolveDays: 7, // pending requests older than this get resolved automatically
  maxAutoResolvePerRun: 2,

  // Per-product behaviour
  baseRate: [2, 9], // units/day assumed for a product with little history
  maxRate: 40,
  coverDays: [5, 10], // days of stock left when a reorder is placed
  leadDays: [8, 18], // average days for a delivery to arrive (slow supplier = items stay low/out a while)
  orderDays: [10, 16], // each delivery covers this many days of demand

  // Safety net so the dashboard always has some low and out-of-stock items
  minOut: 2,
  minLow: 3,
  guardCooldownDays: 3, // never run down an item restocked more recently than this
  lowGuardReach: 3, // low-stock safety net may draw down items up to this × their reorder point

  // Limits on how often runs may happen
  maxManualPerDay: 2, // dashboard button, per UTC day (all admins together)
};

const HOUR = 3600000;
const DAY = 24 * HOUR;
const WEEKDAY = [0.7, 0.9, 1.0, 1.05, 1.1, 1.4, 1.6]; // Sun..Sat
export const BULK_NOTE = 'Large order';

const RESTOCK_NOTES = ['Supplier delivery', 'Weekly restock', 'Replenishment order'];
const SALE_NOTES = ['Bulk order'];
const VOID_NOTES = {
  damage: ['Damaged in storage', 'Packaging torn', null],
  return: ['Customer return', 'Wrong item delivered', null],
};
const DENY_REASONS = [
  'Photo evidence missing',
  'Item not eligible for return',
  'Quantity exceeds damaged units found',
  'Duplicate request',
];

// Users are looked up in SQL; hidden accounts are never used as the visible author.
const ADMIN_SQL = `COALESCE((SELECT MIN(id) FROM users WHERE role = 'admin' AND is_hidden = 0 AND is_active = 1), (SELECT MIN(id) FROM users WHERE role = 'admin'))`;
const STAFF_SQL = `COALESCE((SELECT MIN(id) FROM users WHERE role = 'user' AND is_active = 1), ${ADMIN_SQL})`;

// ---------- helpers ----------
const fmt = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

function hashStr(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function poisson(rng, lambda) {
  if (lambda <= 0) return 0;
  const L = Math.exp(-Math.min(lambda, 100));
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rng();
  } while (p > L);
  return k - 1;
}

const statusOf = (q) => (q <= 0 ? 'out' : q < LOW_STOCK_THRESHOLD ? 'low' : 'in');

// Per-product behaviour, derived from its recent sales and a hash of its name
// (so it is stable from run to run without storing anything extra).
export function profileOf(p, cfg = SIM) {
  const h = hashStr(p.name);
  const span = (range, bits) => range[0] + (((h >>> bits) % 1000) / 999) * (range[1] - range[0]);
  // Recent sales set the pace, but never below this product's own base rate, so activity
  // doesn't fade away as the seeded history ages out.
  const rate = Math.min(cfg.maxRate, Math.max(span(cfg.baseRate, 4), p.sold_60d / 60));
  const coverDays = span(cfg.coverDays, 0);
  const leadDays = span(cfg.leadDays, 10);
  const orderDays = span(cfg.orderDays, 20);
  return {
    rate,
    reorder: Math.min(500, Math.max(LOW_STOCK_THRESHOLD + 5, Math.round(rate * coverDays))),
    restockQty: Math.min(400, Math.max(60, Math.round(rate * orderDays))),
    leadDays,
  };
}

function activeSegments(startMs, endMs, cfg) {
  const segs = [];
  for (let day = Math.floor(startMs / DAY) * DAY; day < endMs; day += DAY) {
    const a = Math.max(startMs, day + cfg.activeStartHour * HOUR);
    const b = Math.min(endMs, day + cfg.activeEndHour * HOUR);
    if (b > a) segs.push([a, b]);
  }
  return segs;
}

function timeIn(rng, segs, fallbackStart, fallbackEnd) {
  const total = segs.reduce((s, [a, b]) => s + (b - a), 0);
  if (total <= 0) return fallbackStart + Math.floor(rng() * (fallbackEnd - fallbackStart));
  let r = rng() * total;
  for (const [a, b] of segs) {
    if (r < b - a) return Math.floor(a + r);
    r -= b - a;
  }
  return Math.floor(segs[segs.length - 1][1] - 1);
}

// ---------- planning (pure: no database) ----------
// products: [{ id, name, quantity, pending_void, sold_60d }]
export function planRun(products, win, rng, cfg = SIM) {
  const startMs = win.startMs + 3 * 60000; // restocks land first
  const segs = activeSegments(startMs, win.endMs, cfg);
  const activeMs = segs.reduce((s, [a, b]) => s + (b - a), 0);
  const share = activeMs / ((cfg.activeEndHour - cfg.activeStartHour) * HOUR);
  const weekday = WEEKDAY[new Date((win.startMs + win.endMs) / 2).getUTCDay()];
  const dtDays = (win.endMs - win.startMs) / DAY;

  const restocks = [];
  const sales = [];
  const state = products.map((p) => ({
    ...p,
    profile: profileOf(p, cfg),
    restocked: 0,
    sold: 0,
  }));
  const projected = (s) => s.quantity + s.restocked - s.sold;

  const addSale = (s, qty, note) => {
    sales.push({
      productId: s.id,
      qty,
      ts: timeIn(rng, segs, startMs, win.endMs),
      note,
      by: rng() < 0.85 ? 'staff' : 'admin',
    });
    s.sold += qty;
  };

  // 1) deliveries: items at or below their reorder point may receive one (lowest stock first)
  const due = state
    .filter((s) => s.quantity <= s.profile.reorder && rng() < 1 - Math.exp(-dtDays / s.profile.leadDays))
    .sort((a, b) => a.quantity - b.quantity)
    .slice(0, cfg.maxRestocksPerRun);
  for (const s of due) {
    const qty = Math.round(s.profile.restockQty * (0.9 + rng() * 0.2));
    restocks.push({
      productId: s.id,
      qty,
      ts: win.startMs + Math.floor(rng() * 120000),
      note: pick(rng, RESTOCK_NOTES),
    });
    s.restocked = qty;
  }

  // 2) normal demand: only a few products sell per run, busier items more often
  if (activeMs > 0) {
    const budget = Math.max(1, Math.round(cfg.maxSalesPerRun * share));
    const buyers = state
      .filter((s) => s.quantity + s.restocked - s.pending_void > 0)
      .map((s) => ({ s, key: Math.pow(rng(), 1 / s.profile.rate) })) // weighted random order
      .sort((a, b) => b.key - a.key)
      .slice(0, budget);
    for (const { s } of buyers) {
      const available = s.quantity + s.restocked - s.pending_void;
      const want = Math.max(1, poisson(rng, s.profile.rate * weekday * cfg.demandScale * share));
      addSale(s, Math.min(want, available), rng() < 0.08 ? pick(rng, SALE_NOTES) : null);
    }
  }

  // 3) safety net: make sure some items are low and some are out
  const counts = () => {
    const c = { in: 0, low: 0, out: 0 };
    for (const s of state) c[statusOf(projected(s))]++;
    return c;
  };
  const recentlyRestocked = (s) =>
    s.last_restock && win.endMs - Date.parse(`${s.last_restock.replace(' ', 'T')}Z`) < cfg.guardCooldownDays * DAY;
  const eligible = (s) => s.restocked === 0 && !recentlyRestocked(s);
  let bulk = 0;

  while (bulk < cfg.maxBulkPerRun && counts().out < cfg.minOut) {
    const c = state
      .filter((s) => eligible(s) && s.pending_void === 0 && projected(s) > 0 && projected(s) <= s.profile.reorder)
      .sort((a, b) => projected(a) - projected(b))[0];
    if (!c) break;
    addSale(c, projected(c), BULK_NOTE);
    bulk++;
  }
  while (bulk < cfg.maxBulkPerRun && counts().low < cfg.minLow) {
    const c = state
      .filter(
        (s) => eligible(s) && projected(s) >= LOW_STOCK_THRESHOLD && projected(s) <= s.profile.reorder * cfg.lowGuardReach
      )
      .sort((a, b) => projected(a) - projected(b))[0];
    if (!c) break;
    const target = Math.max(12 + Math.floor(rng() * 28), c.pending_void + 1);
    const qty = projected(c) - target;
    if (qty < 1) break;
    addSale(c, qty, BULK_NOTE);
    bulk++;
  }

  return { restocks, sales, bulk, state, counts: counts(), projected };
}

// ---------- running (reads and writes the database) ----------
const RESERVED_FOR_1 = `(SELECT COALESCE(SUM(v.quantity), 0) FROM void_requests v WHERE v.product_id = ?1 AND v.status = 'pending')`;
// ?6 = units sold this run, ?7 = units delivered this run. Every event and the stock update
// of one product use the same condition, so for each product either all of it applies or none.
const GUARD = `p.quantity + ?7 - ?6 >= ${RESERVED_FOR_1}`;
const UPDATE_CHUNK = 30; // 3 bound values per product, and D1 allows 100 per statement

export async function runSimulation(db, { endMs, rng = Math.random, cfg = SIM } = {}) {
  const win = { startMs: endMs - cfg.intervalHours * HOUR, endMs };

  // One round trip for everything we need to read
  const [prodRes, whoRes, pendRes, oldRes] = await db.batch([
    db
      .prepare(
        `SELECT p.id, p.name, p.quantity,
                COALESCE((SELECT SUM(e.quantity) FROM inventory_events e
                           WHERE e.product_id = p.id AND e.type = 'sold'
                             AND e.created_at >= ?1 AND e.note IS NOT ?2), 0) AS sold_60d,
                COALESCE((SELECT SUM(v.quantity) FROM void_requests v
                           WHERE v.product_id = p.id AND v.status = 'pending'), 0) AS pending_void,
                (SELECT MAX(e.created_at) FROM inventory_events e
                  WHERE e.product_id = p.id AND e.type = 'restock'
                    AND e.created_at >= ?3) AS last_restock
           FROM products p
          WHERE p.is_archived = 0`
      )
      .bind(fmt(endMs - 60 * DAY), BULK_NOTE, fmt(endMs - 7 * DAY)),
    db.prepare(`SELECT ${ADMIN_SQL} AS admin_id, ${STAFF_SQL} AS staff_id`),
    db.prepare(`SELECT COUNT(*) AS n FROM void_requests WHERE status = 'pending'`),
    db
      .prepare(
        `SELECT id FROM void_requests
          WHERE status = 'pending' AND requested_at <= ?1
          ORDER BY requested_at ASC LIMIT ?2`
      )
      .bind(fmt(endMs - cfg.autoResolveDays * DAY), cfg.maxAutoResolvePerRun),
  ]);

  const { admin_id: adminId, staff_id: staffId } = whoRes.results[0] || {};
  const products = prodRes.results;
  const summary = {
    window: `${fmt(win.startMs)} → ${fmt(win.endMs)} UTC`,
    products: products.length,
    restocks: 0,
    sold_events: 0,
    sold_units: 0,
    large_orders: 0,
    void_created: 0,
    void_approved: 0,
    void_denied: 0,
    skipped: 0,
    stock: null,
  };
  if (!adminId || products.length === 0) return { ...summary, note: 'nothing to do (no admin user or no products)' };

  const plan = planRun(products, win, rng, cfg);
  const who = (by) => (by === 'staff' ? staffId : adminId);
  const restockQty = new Map(plan.restocks.map((r) => [r.productId, r.qty]));
  const soldTotal = new Map();
  for (const x of plan.sales) soldTotal.set(x.productId, (soldTotal.get(x.productId) || 0) + x.qty);
  const lastTs = new Map(); // product id -> latest event time this run
  const touch = (id, ts) => lastTs.set(id, Math.max(lastTs.get(id) || 0, ts));

  const stmts = [];
  const tags = [];
  const push = (tag, stmt) => { stmts.push(stmt); tags.push(tag); };

  for (const r of plan.restocks) {
    touch(r.productId, r.ts);
    push('restock', db
      .prepare(
        `INSERT INTO inventory_events (product_id, type, quantity, unit_price_cents, note, created_by, created_at)
         SELECT p.id, 'restock', ?2, p.unit_price_cents, ?3, ?4, ?5
           FROM products p
          WHERE p.id = ?1 AND p.is_archived = 0 AND ${GUARD}`
      )
      .bind(r.productId, r.qty, r.note, adminId, fmt(r.ts), soldTotal.get(r.productId) || 0, r.qty));
  }

  for (const x of plan.sales) {
    touch(x.productId, x.ts);
    push('sold', db
      .prepare(
        `INSERT INTO inventory_events (product_id, type, quantity, unit_price_cents, note, created_by, created_at)
         SELECT p.id, 'sold', ?2, p.unit_price_cents, ?3, ?4, ?5
           FROM products p
          WHERE p.id = ?1 AND p.is_archived = 0 AND ${GUARD}`
      )
      .bind(x.productId, x.qty, x.note, who(x.by), fmt(x.ts), soldTotal.get(x.productId), restockQty.get(x.productId) || 0));
  }

  // One UPDATE per 30 products: net change in stock (deliveries minus sales) and last-update time
  const touchedIds = [...lastTs.keys()];
  for (let i = 0; i < touchedIds.length; i += UPDATE_CHUNK) {
    const chunk = touchedIds.slice(i, i + UPDATE_CHUNK);
    const values = chunk.map((_, k) => `(?${k * 3 + 1}, ?${k * 3 + 2}, ?${k * 3 + 3})`).join(', ');
    const params = chunk.flatMap((id) => [
      id,
      (restockQty.get(id) || 0) - (soldTotal.get(id) || 0),
      fmt(lastTs.get(id)),
    ]);
    push('update', db
      .prepare(
        `UPDATE products
            SET quantity = products.quantity + d.column2, updated_at = d.column3
           FROM (VALUES ${values}) AS d
          WHERE products.id = d.column1 AND products.is_archived = 0
            AND products.quantity + d.column2 >=
                (SELECT COALESCE(SUM(v.quantity), 0) FROM void_requests v
                  WHERE v.product_id = products.id AND v.status = 'pending')`
      )
      .bind(...params));
  }

  // Old pending requests: most get approved (below), the rest are denied with a reason
  const toApprove = [];
  for (const r of oldRes.results) {
    if (r.id % 10 < 7) {
      toApprove.push(r.id);
    } else {
      push('deny', db
        .prepare(
          `UPDATE void_requests
              SET status = 'denied', deny_reason = ?2, reviewed_by = ?3, reviewed_at = ?4
            WHERE id = ?1 AND status = 'pending'`
        )
        .bind(r.id, DENY_REASONS[r.id % DENY_REASONS.length], adminId, fmt(win.endMs)));
    }
  }

  if (stmts.length) {
    const results = await db.batch(stmts);
    results.forEach((res, i) => {
      const changed = res.meta?.changes ?? 0;
      const tag = tags[i];
      if (tag === 'restock' && changed) summary.restocks++;
      else if (tag === 'sold') {
        if (changed) summary.sold_events++;
        else summary.skipped++;
      } else if (tag === 'deny' && changed) summary.void_denied++;
    });
    for (const s of plan.sales) summary.sold_units += s.qty;
    summary.large_orders = plan.sales.filter((s) => s.note === BULK_NOTE).length;
  }

  for (const id of toApprove) {
    const r = await approveRequest(db, id, adminId);
    if (r.ok) summary.void_approved++;
  }

  // Maybe a new void request from staff (only while the review queue is short)
  const pendingNow = pendRes.results[0].n - oldRes.results.length;
  if (pendingNow < cfg.maxPending && rng() < cfg.voidChance && staffId) {
    const candidates = plan.state.filter((s) => plan.projected(s) - s.pending_void >= 6);
    if (candidates.length) {
      const s = pick(rng, candidates);
      const available = plan.projected(s) - s.pending_void;
      const qty = 1 + Math.floor(rng() * Math.max(1, Math.min(5, Math.floor(available / 5))));
      const reason = rng() < 0.6 ? 'damage' : 'return';
      const id = await insertVoidRequest(db, {
        productId: s.id, qty, reason, note: pick(rng, VOID_NOTES[reason]), userId: staffId,
      });
      if (id) summary.void_created++;
    }
  }

  summary.stock = plan.counts;
  return summary;
}