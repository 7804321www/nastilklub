// Клієнт «Настільного клубу»: односторінковий застосунок на чистому JavaScript.
const view = document.getElementById('view');
const navEl = document.getElementById('nav');
const toastEl = document.getElementById('toast');

// ---------- Допоміжне ----------
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* сховище недоступне */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* сховище недоступне */ } },
};
let token = store.get('token');
let me = null;
let gamesCache = null;

// Екранування HTML: введений користувачем текст ніколи не виконується як код
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let toastTimer;
function toast(msg, isError = false) {
  toastEl.textContent = msg;
  toastEl.className = 'show' + (isError ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.className = ''; }, 3500);
}

async function api(method, path, body) {
  const res = await fetch('/api' + path, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Сталася помилка');
  return data;
}

const fmtDate = (iso) => new Date(iso).toLocaleString('uk-UA', { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const toLocalInput = (iso) => { const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const go = (hash) => { location.hash = hash; };

async function getGames() {
  if (!gamesCache) gamesCache = await api('GET', '/games');
  return gamesCache;
}

function seats(m) {
  const dots = Array.from({ length: m.capacity }, (_, i) => `<i class="${i < m.taken ? 'on' : ''}"></i>`).join('');
  return `<span class="seats" role="img" aria-label="Зайнято ${m.taken} з ${m.capacity} місць">${dots}</span>`;
}

function badge(m) {
  if (m.status === 'cancelled') return '<span class="badge warn">Скасовано</span>';
  if (me && m.organizer_id === me.id) return '<span class="badge">Ваша зустріч</span>';
  if (m.joined) return '<span class="badge">Ви записані</span>';
  if (m.taken >= m.capacity) return '<span class="badge warn">Місць немає</span>';
  return `<span class="badge">Вільно ${m.capacity - m.taken} з ${m.capacity}</span>`;
}

function card(m) {
  return `<a class="card" href="#/meeting/${m.id}">
    <h3>${esc(m.title)}</h3>
    <div class="meta">${esc(m.game_title)} · ${esc(fmtDate(m.starts_at))}</div>
    <div class="meta">${esc(m.place)}</div>
    <div class="row">${seats(m)}${badge(m)}</div>
  </a>`;
}

const listOrEmpty = (items, text) => (items.length ? `<div class="list">${items.map(card).join('')}</div>` : `<div class="empty">${text}</div>`);

// ---------- Навігація ----------
function renderNav() {
  const cur = location.hash || '#/';
  const link = (h, t) => `<a href="${h}" ${cur === h ? 'aria-current="page"' : ''}>${t}</a>`;
  navEl.innerHTML = link('#/', 'Зустрічі') + link('#/new', 'Створити') + link('#/my', 'Мої') +
    (me ? `<span class="who">${esc(me.username)}</span><button type="button" id="logout">Вийти</button>` : link('#/login', 'Вхід'));
  const out = document.getElementById('logout');
  if (out) out.onclick = async () => {
    try { await api('POST', '/logout'); } catch { /* токен уже недійсний */ }
    token = null; me = null; store.del('token');
    toast('Ви вийшли з акаунта');
    go('#/');
    route();
  };
}

// ---------- Екрани ----------
async function listScreen() {
  const games = await getGames();
  view.innerHTML = `<h1>Найближчі зустрічі</h1>
    <div class="filters">
      <label>Гра<select id="f-game"><option value="">Усі ігри</option>${games.map((g) => `<option value="${g.id}">${esc(g.title)}</option>`).join('')}</select></label>
      <label class="check"><input type="checkbox" id="f-free"> Лише з вільними місцями</label>
    </div>
    <div id="list"></div>`;
  const load = async () => {
    const p = new URLSearchParams();
    const g = document.getElementById('f-game').value;
    if (g) p.set('game_id', g);
    if (document.getElementById('f-free').checked) p.set('free', '1');
    const items = await api('GET', '/meetings' + (p.toString() ? '?' + p : ''));
    document.getElementById('list').innerHTML = listOrEmpty(items, 'Зустрічей поки немає. Створіть першу — вкладка «Створити».');
  };
  document.getElementById('f-game').onchange = () => load().catch((e) => toast(e.message, true));
  document.getElementById('f-free').onchange = () => load().catch((e) => toast(e.message, true));
  await load();
}

async function meetingScreen(id) {
  const m = await api('GET', '/meetings/' + id);
  const isOrg = me && m.organizer_id === me.id;
  const open = m.status === 'open';
  let primary = '';
  if (!me) primary = '<a class="btn" href="#/login">Увійдіть, щоб записатися</a>';
  else if (open && !isOrg && m.joined) primary = '<button class="btn ghost" data-act="leave">Скасувати запис</button>';
  else if (open && !isOrg && m.taken >= m.capacity) primary = '<button class="btn" disabled>Місць немає</button>';
  else if (open && !isOrg) primary = '<button class="btn" data-act="join">Записатися</button>';
  const orgBtns = isOrg && open
    ? '<button class="btn ghost" data-act="edit">Редагувати</button><button class="btn danger" data-act="cancel">Скасувати зустріч</button>' : '';

  view.innerHTML = `<p><a href="#/">← До списку</a></p>
    <h1>${esc(m.title)}</h1>
    <div class="panel">
      <div class="row" style="margin-top:0">${seats(m)}${badge(m)}</div>
      <dl>
        <dt>Гра</dt><dd>${esc(m.game_title)} (${m.min_players}–${m.max_players} гравців, ~${m.duration_min} хв)</dd>
        <dt>Коли</dt><dd>${esc(fmtDate(m.starts_at))}</dd>
        <dt>Де</dt><dd>${esc(m.place)}</dd>
        <dt>Організатор</dt><dd>${esc(m.organizer)}</dd>
        <dt>Місця</dt><dd>${m.taken} із ${m.capacity} зайнято</dd>
      </dl>
    </div>
    <div class="actions">${primary}${orgBtns}</div>
    <div id="edit-box"></div>
    <h2>Учасники</h2>
    <ul class="people">${m.participants.map((p) => `<li>${esc(p.username)}</li>`).join('')}</ul>`;

  const act = async (fn, okMsg) => {
    try { await fn(); toast(okMsg); await route(); } catch (e) { toast(e.message, true); }
  };
  view.querySelectorAll('[data-act]').forEach((btn) => {
    btn.onclick = () => {
      const a = btn.dataset.act;
      if (a === 'join') act(() => api('POST', `/meetings/${id}/join`), 'Ви записані на зустріч');
      if (a === 'leave') act(() => api('DELETE', `/meetings/${id}/join`), 'Запис скасовано');
      if (a === 'cancel' && confirm('Скасувати зустріч для всіх учасників?')) act(() => api('DELETE', `/meetings/${id}`), 'Зустріч скасовано');
      if (a === 'edit') showEdit(m);
    };
  });
}

function showEdit(m) {
  const box = document.getElementById('edit-box');
  box.innerHTML = `<form class="stack panel" id="edit-form">
    <label>Назва<input name="title" value="${esc(m.title)}" required minlength="3" maxlength="80"></label>
    <label>Дата і час<input name="starts_at" type="datetime-local" value="${toLocalInput(m.starts_at)}" required></label>
    <label>Місце<input name="place" value="${esc(m.place)}" required minlength="3" maxlength="120"></label>
    <label>Кількість місць<input name="capacity" type="number" min="${m.min_players}" max="${m.max_players}" value="${m.capacity}" required>
      <span class="hint">Для цієї гри: від ${m.min_players} до ${m.max_players}</span></label>
    <div class="actions"><button class="btn" type="submit">Зберегти зміни</button></div>
  </form>`;
  document.getElementById('edit-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await api('PATCH', `/meetings/${m.id}`, {
        title: f.get('title'), place: f.get('place'),
        starts_at: new Date(f.get('starts_at')).toISOString(), capacity: Number(f.get('capacity')),
      });
      toast('Зміни збережено');
      await route();
    } catch (err) { toast(err.message, true); }
  };
}

async function newScreen() {
  if (!me) { toast('Спочатку увійдіть в акаунт', true); return go('#/login'); }
  const games = await getGames();
  view.innerHTML = `<h1>Нова зустріч</h1>
    <form class="stack" id="new-form">
      <label>Гра<select name="game_id" id="n-game">${games.map((g) => `<option value="${g.id}">${esc(g.title)}</option>`).join('')}</select></label>
      <label>Назва зустрічі<input name="title" required minlength="3" maxlength="80" placeholder="Наприклад, Вечір Катану"></label>
      <label>Дата і час<input name="starts_at" type="datetime-local" required></label>
      <label>Місце<input name="place" required minlength="3" maxlength="120" placeholder="Адреса або назва закладу"></label>
      <label>Кількість місць<input name="capacity" id="n-cap" type="number" required>
        <span class="hint" id="n-hint"></span></label>
      <div class="actions"><button class="btn" type="submit">Створити зустріч</button></div>
    </form>`;
  const sel = document.getElementById('n-game');
  const cap = document.getElementById('n-cap');
  const sync = () => {
    const g = games.find((x) => String(x.id) === sel.value);
    cap.min = g.min_players; cap.max = g.max_players;
    if (!cap.value || +cap.value < g.min_players || +cap.value > g.max_players) cap.value = g.min_players;
    document.getElementById('n-hint').textContent = `Для гри «${g.title}»: від ${g.min_players} до ${g.max_players} місць, ~${g.duration_min} хв`;
  };
  sel.onchange = sync; sync();
  document.getElementById('new-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const m = await api('POST', '/meetings', {
        game_id: Number(f.get('game_id')), title: f.get('title'), place: f.get('place'),
        starts_at: new Date(f.get('starts_at')).toISOString(), capacity: Number(f.get('capacity')),
      });
      toast('Зустріч створено');
      go('#/meeting/' + m.id);
    } catch (err) { toast(err.message, true); }
  };
}

async function myScreen() {
  if (!me) { toast('Спочатку увійдіть в акаунт', true); return go('#/login'); }
  const { organized, joined } = await api('GET', '/my');
  view.innerHTML = `<h1>Мої зустрічі</h1>
    <h2>Я організатор</h2>${listOrEmpty(organized, 'Ви ще не створювали зустрічей.')}
    <h2>Я записаний</h2>${listOrEmpty(joined, 'Ви ще не записались на жодну зустріч.')}`;
}

function loginScreen() {
  view.innerHTML = `<h1>Вхід або реєстрація</h1>
    <form class="stack" id="auth-form">
      <label>Ім’я користувача<input name="username" autocomplete="username" required minlength="3" maxlength="20" pattern="[A-Za-z0-9_.\\-]+">
        <span class="hint">3–20 символів: латинські літери, цифри, _ . -</span></label>
      <label>Пароль<input name="password" type="password" autocomplete="current-password" required minlength="6"></label>
      <div class="actions">
        <button class="btn" type="submit" data-mode="login">Увійти</button>
        <button class="btn ghost" type="submit" data-mode="register">Зареєструватися</button>
      </div>
    </form>`;
  let mode = 'login';
  view.querySelectorAll('button[data-mode]').forEach((b) => { b.onclick = () => { mode = b.dataset.mode; }; });
  document.getElementById('auth-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const r = await api('POST', '/' + mode, { username: f.get('username'), password: f.get('password') });
      token = r.token; me = r.user; store.set('token', token);
      toast(mode === 'login' ? 'Ласкаво просимо!' : 'Акаунт створено');
      go('#/');
    } catch (err) { toast(err.message, true); }
  };
}

// ---------- Маршрутизація ----------
async function route() {
  const h = location.hash || '#/';
  renderNav();
  try {
    let m;
    if (h === '#/' || h === '') await listScreen();
    else if ((m = h.match(/^#\/meeting\/(\d+)$/))) await meetingScreen(m[1]);
    else if (h === '#/new') await newScreen();
    else if (h === '#/my') await myScreen();
    else if (h === '#/login') loginScreen();
    else view.innerHTML = '<div class="empty">Сторінку не знайдено. <a href="#/">На головну</a></div>';
  } catch (e) {
    view.innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
  }
  renderNav();
}

async function start() {
  if (token) {
    try { me = (await api('GET', '/me')).user; } catch { token = null; store.del('token'); }
  }
  window.addEventListener('hashchange', route);
  route();
}
start();
