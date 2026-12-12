// Cruyfford Saves — community server (Cloudflare Worker + D1 + R2).
// Accounts, shared decrypted saves with an admin review queue, and one chat room.
// Only the desktop app talks to it (from its main process), so no browser CORS is needed.

const enc = new TextEncoder();
const now = () => Math.floor(Date.now() / 1000);
const DAY = 86400;

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const err = (code, status = 400) => json({ ok: false, error: code }, status);

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const randHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
async function sha256Hex(data) { return hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data)); }
async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256));
}
function safeEqual(a, b) { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; }

const USERNAME = /^[\p{L}\p{N}_.\- ]{2,24}$/u;
const TITLE_ID = /^(PPSA|CUSA)\d{5}$/;
const clean = (s, max) => String(s || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

async function body(req) { try { return await req.json(); } catch { return {}; } }

async function currentUser(req, env) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const row = await env.DB.prepare('SELECT u.id, u.username, u.role, u.muted_until FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?')
    .bind(await sha256Hex(token), now()).first();
  if (!row) return null;
  const admins = String(env.ADMIN_USERS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (admins.includes(row.username.toLowerCase())) row.role = 'admin';
  return row;
}
async function newSession(env, userId) {
  const token = randHex(32);
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(await sha256Hex(token), userId, now() + 30 * DAY).run();
  return token;
}
const pub = (u) => ({ id: u.id, username: u.username, role: u.role });

// Simple per-isolate rate limiter (good enough against accidental floods).
const hits = new Map();
function limited(key, perMinute) {
  const t = Date.now();
  const list = (hits.get(key) || []).filter((x) => t - x < 60000);
  list.push(t);
  hits.set(key, list);
  return list.length > perMinute;
}

const saveOut = (r) => ({ id: r.id, titleId: r.title_id, game: r.game, region: r.region, version: r.version, description: r.description, fileName: r.file_name, size: r.size, sha256: r.sha256, status: r.status, reason: r.reason, downloads: r.downloads, createdAt: r.created_at, decidedAt: r.decided_at, author: r.username });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname.replace(/\/+$/, '');
    const ip = req.headers.get('cf-connecting-ip') || 'local';
    try {
      if (p === '/api/health') return json({ ok: true, name: 'cruyfford-saves-community' });

      // ---- accounts ----------------------------------------------------------------------
      if (p === '/api/auth/register' && req.method === 'POST') {
        if (limited('reg:' + ip, 5)) return err('RATE', 429);
        const b = await body(req);
        const username = clean(b.username, 24);
        const password = String(b.password || '');
        if (!USERNAME.test(username)) return err('BAD_USERNAME');
        if (password.length < 8 || password.length > 200) return err('BAD_PASSWORD');
        const salt = randHex(16);
        const hash = await hashPassword(password, salt);
        try {
          const r = await env.DB.prepare('INSERT INTO users (username, pass_hash, pass_salt, created_at) VALUES (?, ?, ?, ?)').bind(username, hash, salt, now()).run();
          const id = r.meta.last_row_id;
          const token = await newSession(env, id);
          const user = await currentUser(new Request(url, { headers: { authorization: 'Bearer ' + token } }), env);
          return json({ ok: true, token, user: pub(user) });
        } catch (e) {
          if (/UNIQUE/i.test(String(e))) return err('USERNAME_TAKEN', 409);
          throw e;
        }
      }
      if (p === '/api/auth/login' && req.method === 'POST') {
        if (limited('login:' + ip, 10)) return err('RATE', 429);
        const b = await body(req);
        const row = await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(clean(b.username, 24)).first();
        if (!row || !safeEqual(await hashPassword(String(b.password || ''), row.pass_salt), row.pass_hash)) return err('BAD_LOGIN', 401);
        const token = await newSession(env, row.id);
        const user = await currentUser(new Request(url, { headers: { authorization: 'Bearer ' + token } }), env);
        return json({ ok: true, token, user: pub(user) });
      }

      const user = await currentUser(req, env);
      if (p === '/api/auth/logout' && req.method === 'POST') {
        const auth = req.headers.get('authorization') || '';
        if (auth.startsWith('Bearer ')) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(auth.slice(7))).run();
        return json({ ok: true });
      }
      if (p === '/api/me') return user ? json({ ok: true, user: pub(user) }) : err('NO_SESSION', 401);

      // ---- shared saves ------------------------------------------------------------------
      if (p === '/api/saves' && req.method === 'GET') {
        const q = clean(url.searchParams.get('q'), 60);
        const page = Math.max(0, Number(url.searchParams.get('page')) || 0);
        const like = `%${q.replace(/[%_]/g, '')}%`;
        const rs = await env.DB.prepare(`SELECT s.*, u.username FROM saves s JOIN users u ON u.id = s.user_id WHERE s.status = 'approved' AND (? = '' OR s.game LIKE ? OR s.title_id LIKE ?) ORDER BY s.created_at DESC LIMIT 30 OFFSET ?`)
          .bind(q, like, like, page * 30).all();
        return json({ ok: true, saves: rs.results.map(saveOut) });
      }
      if (p === '/api/saves' && req.method === 'POST') {
        if (!user) return err('NO_SESSION', 401);
        if (limited('up:' + user.id, 6)) return err('RATE', 429);
        const form = await req.formData();
        const file = form.get('file');
        const titleId = clean(form.get('titleId'), 9).toUpperCase();
        const game = clean(form.get('game'), 80);
        if (!file || typeof file === 'string') return err('NO_FILE');
        if (!TITLE_ID.test(titleId)) return err('BAD_TITLE');
        if (!game) return err('NO_GAME');
        const max = Number(env.MAX_SAVE_MB || 50) * 1024 * 1024;
        if (file.size > max) return err('TOO_BIG', 413);
        const buf = await file.arrayBuffer();
        const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
        if (!(head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04)) return err('NOT_ZIP');
        const sha = await sha256Hex(buf);
        const key = `saves/${titleId}/${sha.slice(0, 16)}-${randHex(4)}.zip`;
        await env.FILES.put(key, buf, { httpMetadata: { contentType: 'application/zip' } });
        const status = user.role === 'admin' ? 'approved' : 'pending';
        const r = await env.DB.prepare('INSERT INTO saves (user_id, title_id, game, region, version, description, file_key, file_name, size, sha256, status, created_at, decided_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .bind(user.id, titleId, game, clean(form.get('region'), 8), clean(form.get('version'), 16), clean(form.get('description'), 1000), key, clean(file.name, 120) || 'save.zip', buf.byteLength, sha, status, now(), status === 'approved' ? now() : null).run();
        return json({ ok: true, id: r.meta.last_row_id, status });
      }
      let m;
      if ((m = p.match(/^\/api\/saves\/(\d+)\/download$/))) {
        const row = await env.DB.prepare('SELECT * FROM saves WHERE id = ?').bind(Number(m[1])).first();
        if (!row) return err('NOT_FOUND', 404);
        const allowed = row.status === 'approved' || (user && (user.role === 'admin' || user.id === row.user_id));
        if (!allowed) return err('NOT_FOUND', 404);
        const obj = await env.FILES.get(row.file_key);
        if (!obj) return err('FILE_MISSING', 410);
        if (row.status === 'approved') await env.DB.prepare('UPDATE saves SET downloads = downloads + 1 WHERE id = ?').bind(row.id).run();
        return new Response(obj.body, { headers: { 'content-type': 'application/zip', 'x-sha256': row.sha256, 'content-disposition': `attachment; filename="${row.title_id}-${row.id}.zip"` } });
      }
      if ((m = p.match(/^\/api\/saves\/(\d+)$/)) && req.method === 'DELETE') {
        if (!user) return err('NO_SESSION', 401);
        const row = await env.DB.prepare('SELECT * FROM saves WHERE id = ?').bind(Number(m[1])).first();
        if (!row) return err('NOT_FOUND', 404);
        const own = row.user_id === user.id && row.status === 'pending';
        if (!own && user.role !== 'admin') return err('FORBIDDEN', 403);
        await env.FILES.delete(row.file_key);
        await env.DB.prepare('DELETE FROM saves WHERE id = ?').bind(row.id).run();
        return json({ ok: true });
      }
      if (p === '/api/mine') {
        if (!user) return err('NO_SESSION', 401);
        const rs = await env.DB.prepare('SELECT s.*, u.username FROM saves s JOIN users u ON u.id = s.user_id WHERE s.user_id = ? ORDER BY s.created_at DESC LIMIT 100').bind(user.id).all();
        return json({ ok: true, saves: rs.results.map(saveOut) });
      }

      // ---- review queue (admins) ---------------------------------------------------------
      if (p === '/api/review' && req.method === 'GET') {
        if (!user || user.role !== 'admin') return err('FORBIDDEN', 403);
        const rs = await env.DB.prepare(`SELECT s.*, u.username FROM saves s JOIN users u ON u.id = s.user_id WHERE s.status = 'pending' ORDER BY s.created_at ASC LIMIT 100`).all();
        return json({ ok: true, saves: rs.results.map(saveOut) });
      }
      if ((m = p.match(/^\/api\/review\/(\d+)$/)) && req.method === 'POST') {
        if (!user || user.role !== 'admin') return err('FORBIDDEN', 403);
        const b = await body(req);
        const action = b.action === 'approve' ? 'approved' : b.action === 'decline' ? 'declined' : '';
        if (!action) return err('BAD_ACTION');
        const reason = clean(b.reason, 500);
        if (action === 'declined' && !reason) return err('NEED_REASON');
        const r = await env.DB.prepare(`UPDATE saves SET status = ?, reason = ?, decided_at = ? WHERE id = ? AND status = 'pending'`).bind(action, reason, now(), Number(m[1])).run();
        if (!r.meta.changes) return err('NOT_PENDING', 409);
        return json({ ok: true });
      }

      // ---- chat --------------------------------------------------------------------------
      if (p === '/api/chat' && req.method === 'GET') {
        const after = Math.max(0, Number(url.searchParams.get('after')) || 0);
        const rs = after
          ? await env.DB.prepare('SELECT m.id, m.body, m.created_at, u.username, u.role FROM messages m JOIN users u ON u.id = m.user_id WHERE m.id > ? ORDER BY m.id ASC LIMIT 100').bind(after).all()
          : await env.DB.prepare('SELECT * FROM (SELECT m.id, m.body, m.created_at, u.username, u.role FROM messages m JOIN users u ON u.id = m.user_id ORDER BY m.id DESC LIMIT 60) ORDER BY id ASC').all();
        return json({ ok: true, messages: rs.results.map((r) => ({ id: r.id, text: r.body, at: r.created_at, author: r.username, admin: r.role === 'admin' })) });
      }
      if (p === '/api/chat' && req.method === 'POST') {
        if (!user) return err('NO_SESSION', 401);
        if (user.muted_until > now()) return err('MUTED', 403);
        if (limited('chat:' + user.id, 20)) return err('RATE', 429);
        const text = clean((await body(req)).text, 500);
        if (!text) return err('EMPTY');
        const r = await env.DB.prepare('INSERT INTO messages (user_id, body, created_at) VALUES (?, ?, ?)').bind(user.id, text, now()).run();
        return json({ ok: true, id: r.meta.last_row_id });
      }
      if ((m = p.match(/^\/api\/chat\/(\d+)$/)) && req.method === 'DELETE') {
        if (!user) return err('NO_SESSION', 401);
        const row = await env.DB.prepare('SELECT user_id FROM messages WHERE id = ?').bind(Number(m[1])).first();
        if (!row) return err('NOT_FOUND', 404);
        if (row.user_id !== user.id && user.role !== 'admin') return err('FORBIDDEN', 403);
        await env.DB.prepare('DELETE FROM messages WHERE id = ?').bind(Number(m[1])).run();
        return json({ ok: true });
      }
      if (p === '/api/mute' && req.method === 'POST') {
        if (!user || user.role !== 'admin') return err('FORBIDDEN', 403);
        const b = await body(req);
        const hours = Math.max(0, Math.min(24 * 30, Number(b.hours) || 0));
        await env.DB.prepare('UPDATE users SET muted_until = ? WHERE username = ?').bind(now() + hours * 3600, clean(b.username, 24)).run();
        return json({ ok: true });
      }

      return err('NOT_FOUND', 404);
    } catch (e) {
      console.error(e);
      return err('SERVER', 500);
    }
  },
};
