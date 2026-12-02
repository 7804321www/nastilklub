// Інтеграційні тести API: кожен тест піднімає справжній HTTP-сервер із чистою БД у пам'яті.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './db.js';
import { createServer } from './server.js';

async function withServer(fn) {
  const server = createServer(openDb(':memory:'));
  await new Promise((r) => server.listen(0, r));
  const base = `http://localhost:${server.address().port}`;
  const call = async (method, path, body, token) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  };
  const signup = async (name) => (await call('POST', '/api/register', { username: name, password: 'secret123' })).data.token;
  try {
    await fn({ call, signup });
  } finally {
    server.close();
    server.closeAllConnections?.();
  }
}

const inDays = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
const CATAN = 1; // 3–4 гравці
const newMeeting = (over = {}) => ({
  game_id: CATAN, title: 'Вечір Катану', starts_at: inDays(7), place: 'Антикафе «Хід», Луцьк', capacity: 3, ...over,
});

test('1. Реєстрація та вхід', () =>
  withServer(async ({ call }) => {
    const ok = await call('POST', '/api/register', { username: 'olena', password: 'secret123' });
    assert.equal(ok.status, 201);
    assert.ok(ok.data.token);
    assert.equal((await call('POST', '/api/register', { username: 'olena', password: 'other123' })).status, 409);
    assert.equal((await call('POST', '/api/register', { username: 'ab', password: 'secret123' })).status, 400);
    assert.equal((await call('POST', '/api/register', { username: 'maksym', password: '123' })).status, 400);
    const login = await call('POST', '/api/login', { username: 'olena', password: 'secret123' });
    assert.equal(login.status, 200);
    assert.equal((await call('GET', '/api/me', undefined, login.data.token)).data.user.username, 'olena');
    assert.equal((await call('POST', '/api/login', { username: 'olena', password: 'wrong-pass' })).status, 401);
  }));

test('2. Каталог ігор містить початкові дані', () =>
  withServer(async ({ call }) => {
    const r = await call('GET', '/api/games');
    assert.equal(r.status, 200);
    assert.equal(r.data.length, 8);
    const catan = r.data.find((g) => g.title === 'Катан');
    assert.equal(catan.min_players, 3);
    assert.equal(catan.max_players, 4);
  }));

test('3. Створення зустрічі та її валідація', () =>
  withServer(async ({ call, signup }) => {
    const t = await signup('olena');
    assert.equal((await call('POST', '/api/meetings', newMeeting())).status, 401);
    assert.equal((await call('POST', '/api/meetings', newMeeting({ capacity: 9 }), t)).status, 400);
    assert.equal((await call('POST', '/api/meetings', newMeeting({ starts_at: inDays(-1) }), t)).status, 400);
    assert.equal((await call('POST', '/api/meetings', newMeeting({ game_id: 999 }), t)).status, 400);
    const ok = await call('POST', '/api/meetings', newMeeting(), t);
    assert.equal(ok.status, 201);
    assert.equal(ok.data.taken, 1); // організатор займає місце
    assert.equal(ok.data.participants[0].username, 'olena');
  }));

test('4. Запис на зустріч: повтор, переповнення, вихід', () =>
  withServer(async ({ call, signup }) => {
    const [a, b, c, d] = [await signup('anna'), await signup('borys'), await signup('cira'), await signup('danylo')];
    const id = (await call('POST', '/api/meetings', newMeeting(), a)).data.id;
    assert.equal((await call('POST', `/api/meetings/${id}/join`, undefined, b)).status, 201);
    assert.equal((await call('POST', `/api/meetings/${id}/join`, undefined, b)).status, 409); // повтор
    assert.equal((await call('POST', `/api/meetings/${id}/join`, undefined, c)).status, 201);
    assert.equal((await call('POST', `/api/meetings/${id}/join`, undefined, d)).status, 409); // немає місць
    assert.equal((await call('DELETE', `/api/meetings/${id}/join`, undefined, c)).status, 204);
    assert.equal((await call('POST', `/api/meetings/${id}/join`, undefined, d)).status, 201); // місце звільнилось
    assert.equal((await call('DELETE', `/api/meetings/${id}/join`, undefined, a)).status, 409); // організатор
    const detail = await call('GET', `/api/meetings/${id}`);
    assert.deepEqual(detail.data.participants.map((p) => p.username), ['anna', 'borys', 'danylo']);
  }));

test('5. Редагування та скасування лише організатором', () =>
  withServer(async ({ call, signup }) => {
    const [a, b] = [await signup('anna'), await signup('borys')];
    const id = (await call('POST', '/api/meetings', newMeeting(), a)).data.id;
    await call('POST', `/api/meetings/${id}/join`, undefined, b);
    assert.equal((await call('PATCH', `/api/meetings/${id}`, { title: 'Нова назва' }, b)).status, 403);
    assert.equal((await call('DELETE', `/api/meetings/${id}`, undefined, b)).status, 403);
    const edit = await call('PATCH', `/api/meetings/${id}`, { title: 'Нова назва', capacity: 4 }, a);
    assert.equal(edit.status, 200);
    assert.equal(edit.data.capacity, 4);
    assert.equal((await call('PATCH', `/api/meetings/${id}`, { capacity: 3 }, a)).status, 200);
    assert.equal((await call('DELETE', `/api/meetings/${id}`, undefined, a)).status, 204);
    assert.equal((await call('GET', '/api/meetings')).data.length, 0); // зникла зі списку
    assert.equal((await call('POST', `/api/meetings/${id}/join`, undefined, b)).status, 409);
    assert.equal((await call('PATCH', `/api/meetings/${id}`, { title: 'Ще раз' }, a)).status, 409);
  }));

test('6. Фільтри та розділ «Мої зустрічі»', () =>
  withServer(async ({ call, signup }) => {
    const [a, b] = [await signup('anna'), await signup('borys')];
    const m1 = (await call('POST', '/api/meetings', newMeeting(), a)).data.id;
    await call('POST', '/api/meetings', newMeeting({ game_id: 2, capacity: 2, title: 'Каркасон удвох' }), a);
    assert.equal((await call('GET', '/api/meetings')).data.length, 2);
    const byGame = await call('GET', `/api/meetings?game_id=${CATAN}`);
    assert.equal(byGame.data.length, 1);
    assert.equal(byGame.data[0].id, m1);
    await call('POST', `/api/meetings/${m1}/join`, undefined, b);
    await call('POST', `/api/meetings/${m1}/join`, undefined, (await signup('cira')));
    assert.equal((await call('GET', '/api/meetings?free=1')).data.length, 1); // Катан заповнено
    const my = await call('GET', '/api/my', undefined, b);
    assert.equal(my.data.joined.length, 1);
    assert.equal(my.data.organized.length, 0);
    assert.equal((await call('GET', '/api/my')).status, 401);
  }));

test('7. Вихід анулює токен; невідомий маршрут — 404', () =>
  withServer(async ({ call, signup }) => {
    const t = await signup('anna');
    assert.equal((await call('POST', '/api/logout', undefined, t)).status, 204);
    assert.equal((await call('GET', '/api/me', undefined, t)).status, 401);
    assert.equal((await call('GET', '/api/nope')).status, 404);
    assert.equal((await call('GET', '/api/meetings/9999')).status, 404);
  }));

test('8. Одночасний запис: 5 гравців на 2 вільні місця', () =>
  withServer(async ({ call, signup }) => {
    const org = await signup('organizer');
    const id = (await call('POST', '/api/meetings', newMeeting({ capacity: 3 }), org)).data.id;
    const tokens = await Promise.all(['player1', 'player2', 'player3', 'player4', 'player5'].map(signup));
    const results = await Promise.all(tokens.map((t) => call('POST', `/api/meetings/${id}/join`, undefined, t)));
    assert.equal(results.filter((r) => r.status === 201).length, 2);
    assert.equal(results.filter((r) => r.status === 409).length, 3);
    assert.equal((await call('GET', `/api/meetings/${id}`)).data.taken, 3);
  }));
