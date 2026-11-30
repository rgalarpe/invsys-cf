import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { verifyPassword, hashPassword, PBKDF2_ITERATIONS } from './lib/password.js';
import { checkPassword } from './lib/password-policy.js';
import { newToken, sha256Hex, SESSION_COOKIE, SESSION_DAYS } from './lib/session.js';
import { requireAuth, blockDemo } from './middleware.js';

const auth = new Hono();
const MAX_FAILS = 5; // per email + IP, per 15 minutes

// Used when the email doesn't exist, so response time doesn't reveal valid emails
const DUMMY = {
  hash: btoa('\0'.repeat(32)),
  salt: btoa('\0'.repeat(16)),
  iterations: PBKDF2_ITERATIONS,
};

auth.post('/login', async (c) => {
  let body;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid request' }, 400);
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!email || !password || email.length > 254 || password.length > 200) {
    return c.json({ error: 'Invalid email or password' }, 400);
  }

  const db = c.env.DB;
  const key = `${email}|${c.req.header('cf-connecting-ip') || 'local'}`;

  const attempt = await db
    .prepare(
      `SELECT count FROM login_attempts
        WHERE key = ?1 AND window_start > datetime('now', '-15 minutes')`
    )
    .bind(key)
    .first();
  if (attempt && attempt.count >= MAX_FAILS) {
    return c.json({ error: 'Too many attempts. Try again in a few minutes.' }, 429);
  }

  const user = await db
    .prepare(
      `SELECT id, email, name, role, must_change_password,
              password_hash, password_salt, password_iterations
         FROM users WHERE email = ?1 AND is_active = 1`
    )
    .bind(email)
    .first();

  const ok = await verifyPassword(
    password,
    user
      ? { hash: user.password_hash, salt: user.password_salt, iterations: user.password_iterations }
      : DUMMY
  );

  if (!user || !ok) {
    await db
      .prepare(
        `INSERT INTO login_attempts (key, count, window_start)
         VALUES (?1, 1, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET
           count = CASE WHEN window_start > datetime('now', '-15 minutes') THEN count + 1 ELSE 1 END,
           window_start = CASE WHEN window_start > datetime('now', '-15 minutes') THEN window_start ELSE datetime('now') END`
      )
      .bind(key)
      .run();
    return c.json({ error: 'Invalid email or password' }, 401);
  }

  await db.prepare('DELETE FROM login_attempts WHERE key = ?1').bind(key).run();

  const token = newToken();
  await db
    .prepare(
      `INSERT INTO sessions (id, user_id, expires_at)
       VALUES (?1, ?2, datetime('now', '+${SESSION_DAYS} days'))`
    )
    .bind(await sha256Hex(token), user.id)
    .run();

  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  });

  return c.json({
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      must_change_password: user.must_change_password,
    },
  });
});

auth.post('/logout', async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?1')
      .bind(await sha256Hex(token))
      .run();
  }
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
  return c.json({ ok: true });
});

auth.get('/me', requireAuth, (c) => c.json({ user: c.get('user') }));


auth.post('/change-password', requireAuth, blockDemo, async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => null);
  const current = typeof body?.current_password === 'string' ? body.current_password : '';
  const next = typeof body?.new_password === 'string' ? body.new_password : '';

  if (!current || current.length > 200) return c.json({ error: 'Enter your current password' }, 400);
  const problem = checkPassword(next, { email: user.email });
  if (problem) return c.json({ error: problem }, 400);
  if (next === current) {
    return c.json({ error: 'Choose a password different from your current one' }, 400);
  }

  const db = c.env.DB;
  const key = `chg|${user.id}`;

  const attempt = await db
    .prepare(
      `SELECT count FROM login_attempts
        WHERE key = ?1 AND window_start > datetime('now', '-15 minutes')`
    )
    .bind(key)
    .first();
  if (attempt && attempt.count >= MAX_FAILS) {
    return c.json({ error: 'Too many attempts. Try again in a few minutes.' }, 429);
  }

  const row = await db
    .prepare('SELECT password_hash, password_salt, password_iterations FROM users WHERE id = ?1')
    .bind(user.id)
    .first();
  const ok = await verifyPassword(current, {
    hash: row.password_hash,
    salt: row.password_salt,
    iterations: row.password_iterations,
  });

  if (!ok) {
    await db
      .prepare(
        `INSERT INTO login_attempts (key, count, window_start)
         VALUES (?1, 1, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET
           count = CASE WHEN window_start > datetime('now', '-15 minutes') THEN count + 1 ELSE 1 END,
           window_start = CASE WHEN window_start > datetime('now', '-15 minutes') THEN window_start ELSE datetime('now') END`
      )
      .bind(key)
      .run();
    return c.json({ error: 'Current password is incorrect' }, 400);
  }

  const { hash, salt, iterations } = await hashPassword(next);
  const sid = await sha256Hex(getCookie(c, SESSION_COOKIE));

  // Update the password, sign out every OTHER session, and clear failed attempts
  await db.batch([
    db
      .prepare(
        `UPDATE users
            SET password_hash = ?1, password_salt = ?2, password_iterations = ?3, must_change_password = 0
          WHERE id = ?4`
      )
      .bind(hash, salt, iterations, user.id),
    db.prepare('DELETE FROM sessions WHERE user_id = ?1 AND id <> ?2').bind(user.id, sid),
    db.prepare('DELETE FROM login_attempts WHERE key = ?1').bind(key),
  ]);

  return c.json({ ok: true });
});

// ---------- demo sign-in ----------
// The button posts nothing. The server decides which account to open from the DEMO_EMAIL secret,
// so no credential ever reaches the browser, and no password is stored for it anywhere.
const DEMO_HOURS = 2;
const DEMO_MAX_PER_15_MIN = 10; // per visitor (IP)

auth.get('/demo-available', (c) => c.json({ enabled: Boolean((c.env.DEMO_EMAIL || '').trim()) }));

auth.post('/demo', async (c) => {
  const email = (c.env.DEMO_EMAIL || '').trim().toLowerCase();
  if (!email) return c.json({ error: 'Demo sign-in is not enabled' }, 404);

  const db = c.env.DB;
  const key = `demo|${c.req.header('cf-connecting-ip') || 'local'}`;

  const attempt = await db
    .prepare(
      `SELECT count FROM login_attempts
        WHERE key = ?1 AND window_start > datetime('now', '-15 minutes')`
    )
    .bind(key)
    .first();
  if (attempt && attempt.count >= DEMO_MAX_PER_15_MIN) {
    return c.json({ error: 'Too many demo sign-ins. Try again in a few minutes.' }, 429);
  }
  await db
    .prepare(
      `INSERT INTO login_attempts (key, count, window_start)
       VALUES (?1, 1, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN window_start > datetime('now', '-15 minutes') THEN count + 1 ELSE 1 END,
         window_start = CASE WHEN window_start > datetime('now', '-15 minutes') THEN window_start ELSE datetime('now') END`
    )
    .bind(key)
    .run();

  const user = await db
    .prepare(
      `SELECT id, email, name, role FROM users
        WHERE email = ?1 AND is_active = 1 AND must_change_password = 0`
    )
    .bind(email)
    .first();
  if (!user) return c.json({ error: 'Demo sign-in is not available right now' }, 503);

  const token = newToken();
  await db
    .prepare(
      `INSERT INTO sessions (id, user_id, expires_at, is_demo)
       VALUES (?1, ?2, datetime('now', '+${DEMO_HOURS} hours'), 1)`
    )
    .bind(await sha256Hex(token), user.id)
    .run();

  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax',
    path: '/',
    maxAge: DEMO_HOURS * 60 * 60,
  });

  return c.json({ user: { ...user, must_change_password: 0, is_demo: 1 } });
});

export default auth;