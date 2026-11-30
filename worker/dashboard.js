import { Hono } from 'hono';
import { requireAuth, requireAdmin } from './middleware.js';
import { LOW_STOCK_THRESHOLD } from './lib/constants.js';

const ACTION_LIMIT = 1000; // paged in the browser, 50 per page
const T = LOW_STOCK_THRESHOLD; // a code constant, safe to put in SQL

const dashboard = new Hono();
dashboard.use('*', requireAuth);
dashboard.use('*', requireAdmin);

dashboard.get('/', async (c) => {
  const db = c.env.DB;

  const [totals, cats, voids, outs, lows] = await db.batch([
    db.prepare(
      `SELECT COUNT(*) AS items,
              COALESCE(SUM(quantity), 0) AS units,
              COALESCE(SUM(quantity * unit_price_cents), 0) AS value_cents,
              COALESCE(SUM(CASE WHEN quantity > 0 AND quantity < ${T} THEN 1 ELSE 0 END), 0) AS low_count,
              COALESCE(SUM(CASE WHEN quantity = 0 THEN 1 ELSE 0 END), 0) AS out_count,
              (SELECT COUNT(*) FROM void_requests WHERE status = 'pending') AS pending_void_count,
              (SELECT COUNT(*) FROM void_requests WHERE status = 'approved') AS approved_void_count,
              (SELECT COUNT(*) FROM inventory_events WHERE type = 'sold') AS sold_count,
              (SELECT COALESCE(SUM(quantity), 0) FROM inventory_events WHERE type = 'sold') AS sold_units
         FROM products
        WHERE is_archived = 0`
    ),
    db.prepare(
      `SELECT c.id, c.name AS category,
              COUNT(p.id) AS items,
              COALESCE(SUM(p.quantity), 0) AS units,
              COALESCE(SUM(p.quantity * p.unit_price_cents), 0) AS value_cents
         FROM categories c
         JOIN products p ON p.category_id = c.id AND p.is_archived = 0
        GROUP BY c.id
        ORDER BY c.name COLLATE NOCASE`
    ),
    db
      .prepare(
        `SELECT v.id, v.product_id, p.name AS product_name, v.quantity, v.reason, v.note,
                u.name AS by_name, v.requested_at
           FROM void_requests v
           JOIN products p ON p.id = v.product_id
           JOIN users u ON u.id = v.requested_by
          WHERE v.status = 'pending'
          ORDER BY v.requested_at ASC, v.id ASC
          LIMIT ?`
      )
      .bind(ACTION_LIMIT),
    db
      .prepare(
        `SELECT p.id, p.name, c.name AS category, p.updated_at
           FROM products p
           JOIN categories c ON c.id = p.category_id
          WHERE p.is_archived = 0 AND p.quantity = 0
          ORDER BY p.updated_at DESC, p.name COLLATE NOCASE
          LIMIT ?`
      )
      .bind(ACTION_LIMIT),
    db
      .prepare(
        `SELECT p.id, p.name, c.name AS category, p.quantity, p.updated_at
           FROM products p
           JOIN categories c ON c.id = p.category_id
          WHERE p.is_archived = 0 AND p.quantity > 0 AND p.quantity < ${T}
          ORDER BY p.quantity ASC, p.name COLLATE NOCASE
          LIMIT ?`
      )
      .bind(ACTION_LIMIT),
  ]);

  return c.json({
    totals: totals.results[0],
    by_category: cats.results,
    pending_voids: voids.results,
    out_of_stock: outs.results,
    low_stock: lows.results,
    low_threshold: T,
  });
});

const PAGE_SIZE = 50;
const pageOf = (c) => Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);

// All sold transactions. Default: newest first. ?order=asc flips it.
dashboard.get('/sold', async (c) => {
  const dir = c.req.query('order') === 'asc' ? 'ASC' : 'DESC';
  const page = pageOf(c);
  const [list, cnt] = await c.env.DB.batch([c.env.DB
    .prepare(
      `SELECT e.id, e.product_id, p.name AS product_name, e.quantity, e.unit_price_cents,
              e.quantity * e.unit_price_cents AS total_cents, u.name AS by_name, e.created_at
         FROM inventory_events e
         JOIN products p ON p.id = e.product_id
         JOIN users u ON u.id = e.created_by
        WHERE e.type = 'sold'
        ORDER BY e.created_at ${dir}, e.id ${dir}
        LIMIT ? OFFSET ?`
    )
    .bind(PAGE_SIZE, (page - 1) * PAGE_SIZE),
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM inventory_events WHERE type = 'sold'"),
  ]);
  return c.json({ rows: list.results, total: cnt.results[0].n, page, pageSize: PAGE_SIZE });
});

// Void entries (pending + approved). Default: oldest first. ?status=pending|approved|all, ?order=desc
dashboard.get('/voids', async (c) => {
  const dir = c.req.query('order') === 'desc' ? 'DESC' : 'ASC';
  const s = c.req.query('status');
  const status = s === 'pending' || s === 'approved' ? s : null;
  const page = pageOf(c);
  const [list, cnt] = await c.env.DB.batch([c.env.DB
    .prepare(
      `SELECT v.id, v.product_id, p.name AS product_name, v.quantity, v.reason, v.note, v.status,
              u.name AS by_name, v.requested_at, v.reviewed_at
         FROM void_requests v
         JOIN products p ON p.id = v.product_id
         JOIN users u ON u.id = v.requested_by
        WHERE v.status IN ('pending','approved') AND (?1 IS NULL OR v.status = ?1)
        ORDER BY v.requested_at ${dir}, v.id ${dir}
        LIMIT ?2 OFFSET ?3`
    )
    .bind(status, PAGE_SIZE, (page - 1) * PAGE_SIZE),
    c.env.DB
      .prepare("SELECT COUNT(*) AS n FROM void_requests WHERE status IN ('pending','approved') AND (?1 IS NULL OR status = ?1)")
      .bind(status),
  ]);
  return c.json({ rows: list.results, total: cnt.results[0].n, page, pageSize: PAGE_SIZE });
});

export default dashboard;