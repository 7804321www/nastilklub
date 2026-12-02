// HTTP-сервер: REST API, автентифікація, валідація, роздача статичних файлів клієнта.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- Паролі та токени ----------
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}
function verifyPassword(password, salt, expectedHex) {
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// ---------- Валідація ----------
const USERNAME_RE = /^[A-Za-z0-9_.-]{3,20}$/;

function vCredentials(body) {
  const { username, password } = body ?? {};
  if (typeof username !== 'string' || !USERNAME_RE.test(username))
    throw new HttpError(400, 'Ім’я користувача: 3–20 символів, літери, цифри та _ . -');
  if (typeof password !== 'string' || password.length < 6 || password.length > 100)
    throw new HttpError(400, 'Пароль має містити щонайменше 6 символів');
  return { username, password };
}
function vText(v, min, max, label) {
  if (typeof v !== 'string' || v.trim().length < min || v.trim().length > max)
    throw new HttpError(400, `${label} має містити від ${min} до ${max} символів`);
  return v.trim();
}
function vDate(v) {
  const d = typeof v === 'string' ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime())) throw new HttpError(400, 'Некоректна дата та час');
  if (d.getTime() <= Date.now()) throw new HttpError(400, 'Дата зустрічі не може бути в минулому');
  return d.toISOString();
}
function vCapacity(v, game) {
  if (!Number.isInteger(v)) throw new HttpError(400, 'Кількість місць має бути цілим числом');
  if (v < game.min_players || v > game.max_players)
    throw new HttpError(
      400,
      `Для гри «${game.title}» кількість місць має бути від ${game.min_players} до ${game.max_players}`
    );
  return v;
}

// ---------- SQL ----------
const MEETING_SELECT = `
SELECT m.id, m.game_id, g.title AS game_title, g.min_players, g.max_players, g.duration_min,
       m.title, m.starts_at, m.place, m.capacity, m.status, m.organizer_id, u.username AS organizer,
       (SELECT COUNT(*) FROM registrations r WHERE r.meeting_id = m.id) AS taken,
       (SELECT COUNT(*) FROM registrations r WHERE r.meeting_id = m.id AND r.user_id = ?) AS joined
FROM meetings m
JOIN games g ON g.id = m.game_id
JOIN users u ON u.id = m.organizer_id`;

const asMeeting = (row) => ({ ...row, joined: row.joined > 0 });

export function createServer(db) {
  const q = (sql) => db.prepare(sql);
  const routes = [];

  function route(method, pattern, handler) {
    const keys = [];
    const re = new RegExp(
      '^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$'
    );
    routes.push({ method, re, keys, handler });
  }

  function getMeeting(id, userId = 0) {
    const row = q(`${MEETING_SELECT} WHERE m.id = ?`).get(userId, id);
    return row ? asMeeting(row) : null;
  }
  function getMeetingOr404(rawId, userId = 0) {
    const id = Number(rawId);
    const m = Number.isInteger(id) ? getMeeting(id, userId) : null;
    if (!m) throw new HttpError(404, 'Зустріч не знайдено');
    return m;
  }
  function participants(meetingId) {
    return q(
      `SELECT u.id, u.username FROM registrations r JOIN users u ON u.id = r.user_id
       WHERE r.meeting_id = ? ORDER BY r.id`
    ).all(meetingId);
  }
  function getGame(id) {
    const game = Number.isInteger(id) ? q('SELECT * FROM games WHERE id = ?').get(id) : null;
    if (!game) throw new HttpError(400, 'Обрану гру не знайдено в каталозі');
    return game;
  }
  function requireUser(ctx) {
    if (!ctx.user) throw new HttpError(401, 'Потрібно увійти в систему');
    return ctx.user;
  }
  function issueToken(userId) {
    const token = crypto.randomBytes(24).toString('hex');
    q('INSERT INTO sessions (token, user_id) VALUES (?, ?)').run(token, userId);
    return token;
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  // ---------- Автентифікація ----------
  route('POST', '/api/register', ({ body }) => {
    const { username, password } = vCredentials(body);
    if (q('SELECT 1 FROM users WHERE username = ?').get(username))
      throw new HttpError(409, 'Це ім’я користувача вже зайняте');
    const { salt, hash } = hashPassword(password);
    const info = q('INSERT INTO users (username, salt, password_hash) VALUES (?,?,?)').run(
      username, salt, hash
    );
    const id = Number(info.lastInsertRowid);
    return { status: 201, data: { token: issueToken(id), user: { id, username } } };
  });

  route('POST', '/api/login', ({ body }) => {
    const { username, password } = body ?? {};
    const row =
      typeof username === 'string' && typeof password === 'string'
        ? q('SELECT * FROM users WHERE username = ?').get(username)
        : null;
    if (!row || !verifyPassword(password, row.salt, row.password_hash))
      throw new HttpError(401, 'Невірне ім’я користувача або пароль');
    return { data: { token: issueToken(row.id), user: { id: row.id, username: row.username } } };
  });

  route('POST', '/api/logout', (ctx) => {
    requireUser(ctx);
    q('DELETE FROM sessions WHERE token = ?').run(ctx.token);
    return { status: 204 };
  });

  route('GET', '/api/me', (ctx) => ({ data: { user: requireUser(ctx) } }));

  // ---------- Каталог і зустрічі ----------
  route('GET', '/api/games', () => ({
    data: q('SELECT * FROM games ORDER BY title').all(),
  }));

  route('GET', '/api/meetings', ({ query, user }) => {
    const conds = ["m.status = 'open'", 'm.starts_at >= ?'];
    const args = [user ? user.id : 0, new Date().toISOString()];
    if (query.game_id) {
      const gid = Number(query.game_id);
      if (!Number.isInteger(gid)) throw new HttpError(400, 'Некоректний ідентифікатор гри');
      conds.push('m.game_id = ?');
      args.push(gid);
    }
    const free = query.free === '1' ? 'WHERE taken < capacity' : '';
    const rows = q(
      `SELECT * FROM (${MEETING_SELECT} WHERE ${conds.join(' AND ')}) ${free} ORDER BY starts_at`
    ).all(...args);
    return { data: rows.map(asMeeting) };
  });

  route('GET', '/api/meetings/:id', ({ params, user }) => {
    const m = getMeetingOr404(params.id, user ? user.id : 0);
    return { data: { ...m, participants: participants(m.id) } };
  });

  route('POST', '/api/meetings', (ctx) => {
    const user = requireUser(ctx);
    const b = ctx.body ?? {};
    const game = getGame(b.game_id);
    const title = vText(b.title, 3, 80, 'Назва');
    const place = vText(b.place, 3, 120, 'Місце');
    const startsAt = vDate(b.starts_at);
    const capacity = vCapacity(b.capacity, game);
    const id = transaction(() => {
      const info = q(
        'INSERT INTO meetings (game_id, organizer_id, title, starts_at, place, capacity) VALUES (?,?,?,?,?,?)'
      ).run(game.id, user.id, title, startsAt, place, capacity);
      const mid = Number(info.lastInsertRowid);
      // Організатор автоматично займає одне місце
      q('INSERT INTO registrations (meeting_id, user_id) VALUES (?,?)').run(mid, user.id);
      return mid;
    });
    const m = getMeeting(id, user.id);
    return { status: 201, data: { ...m, participants: participants(id) } };
  });

  route('PATCH', '/api/meetings/:id', (ctx) => {
    const user = requireUser(ctx);
    const m = getMeetingOr404(ctx.params.id, user.id);
    if (m.organizer_id !== user.id) throw new HttpError(403, 'Редагувати зустріч може лише її організатор');
    if (m.status !== 'open') throw new HttpError(409, 'Скасовану зустріч редагувати не можна');
    const b = ctx.body ?? {};
    const next = {
      title: b.title !== undefined ? vText(b.title, 3, 80, 'Назва') : m.title,
      place: b.place !== undefined ? vText(b.place, 3, 120, 'Місце') : m.place,
      starts_at: b.starts_at !== undefined ? vDate(b.starts_at) : m.starts_at,
      capacity: m.capacity,
    };
    if (b.capacity !== undefined) {
      next.capacity = vCapacity(b.capacity, m);
      if (next.capacity < m.taken)
        throw new HttpError(409, `Не можна зменшити кількість місць нижче вже записаних гравців (${m.taken})`);
    }
    q('UPDATE meetings SET title=?, place=?, starts_at=?, capacity=? WHERE id=?').run(
      next.title, next.place, next.starts_at, next.capacity, m.id
    );
    return { data: { ...getMeeting(m.id, user.id), participants: participants(m.id) } };
  });

  route('DELETE', '/api/meetings/:id', (ctx) => {
    const user = requireUser(ctx);
    const m = getMeetingOr404(ctx.params.id, user.id);
    if (m.organizer_id !== user.id) throw new HttpError(403, 'Скасувати зустріч може лише її організатор');
    q("UPDATE meetings SET status = 'cancelled' WHERE id = ?").run(m.id);
    return { status: 204 };
  });

  // ---------- Запис на зустріч ----------
  route('POST', '/api/meetings/:id/join', (ctx) => {
    const user = requireUser(ctx);
    const id = getMeetingOr404(ctx.params.id).id;
    // Перевірка вільних місць і вставка запису — в одній транзакції
    transaction(() => {
      const m = getMeeting(id);
      if (m.status !== 'open') throw new HttpError(409, 'Зустріч скасовано');
      if (new Date(m.starts_at) < new Date()) throw new HttpError(409, 'Зустріч уже відбулась');
      if (q('SELECT 1 FROM registrations WHERE meeting_id = ? AND user_id = ?').get(id, user.id))
        throw new HttpError(409, 'Ви вже записані на цю зустріч');
      if (m.taken >= m.capacity) throw new HttpError(409, 'Вільних місць немає');
      try {
        q('INSERT INTO registrations (meeting_id, user_id) VALUES (?,?)').run(id, user.id);
      } catch (e) {
        if (/UNIQUE/i.test(String(e.message))) throw new HttpError(409, 'Ви вже записані на цю зустріч');
        throw e;
      }
    });
    return { status: 201, data: { ...getMeeting(id, user.id), participants: participants(id) } };
  });

  route('DELETE', '/api/meetings/:id/join', (ctx) => {
    const user = requireUser(ctx);
    const m = getMeetingOr404(ctx.params.id);
    if (m.organizer_id === user.id)
      throw new HttpError(409, 'Організатор не може вийти зі своєї зустрічі, її можна лише скасувати');
    const info = q('DELETE FROM registrations WHERE meeting_id = ? AND user_id = ?').run(m.id, user.id);
    if (info.changes === 0) throw new HttpError(404, 'Ви не записані на цю зустріч');
    return { status: 204 };
  });

  route('GET', '/api/my', (ctx) => {
    const user = requireUser(ctx);
    const organized = q(`${MEETING_SELECT} WHERE m.organizer_id = ? ORDER BY m.starts_at`)
      .all(user.id, user.id).map(asMeeting);
    const joined = q(
      `${MEETING_SELECT} WHERE m.organizer_id != ? AND EXISTS
         (SELECT 1 FROM registrations r WHERE r.meeting_id = m.id AND r.user_id = ?)
       ORDER BY m.starts_at`
    ).all(user.id, user.id, user.id).map(asMeeting);
    return { data: { organized, joined } };
  });

  // ---------- Обробка запитів ----------
  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > 100_000) {
          reject(new HttpError(413, 'Запит завеликий'));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        if (size === 0) return resolve(undefined);
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(new HttpError(400, 'Некоректний JSON'));
        }
      });
      req.on('error', reject);
    });
  }

  function sendJson(res, status, data) {
    if (status === 204) {
      res.writeHead(204);
      return res.end();
    }
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
  }

  function serveStatic(req, res, pathname) {
    const rel = pathname === '/' ? '/index.html' : pathname;
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 403, { error: 'Заборонено' });
    fs.readFile(file, (err, content) => {
      if (err) return sendJson(res, 404, { error: 'Сторінку не знайдено' });
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : content);
    });
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname = decodeURIComponent(url.pathname);
      if (!pathname.startsWith('/api/')) {
        if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, pathname);
        throw new HttpError(404, 'Маршрут не знайдено');
      }
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const match = r.re.exec(pathname);
        if (!match) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, match[i + 1]]));
        const auth = req.headers.authorization || '';
        const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : null;
        const user = token
          ? q('SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?').get(token) ?? null
          : null;
        const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req) : undefined;
        const out = r.handler({ params, query: Object.fromEntries(url.searchParams), body, user, token }) ?? {};
        return sendJson(res, out.status ?? 200, out.data);
      }
      throw new HttpError(404, 'Маршрут не знайдено');
    } catch (e) {
      if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message });
      console.error(e);
      sendJson(res, 500, { error: 'Внутрішня помилка сервера' });
    }
  });
}

// Запуск: node server.js
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dbPath = process.env.DB_PATH || path.join(__dirname, 'data', 'nastolklub.db');
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const port = Number(process.env.PORT) || 3000;
  createServer(openDb(dbPath)).listen(port, () =>
    console.log(`Настільний клуб запущено: http://localhost:${port}`)
  );
}
