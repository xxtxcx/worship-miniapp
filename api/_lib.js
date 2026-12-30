'use strict';
const crypto = require('crypto');

const NOTION_API = 'https://api.notion.com/v1';
const DB = {
  people: '35dedeb894a14092a79e4de805a88b16',
  songs: '5deee4489145405e969b35e69d99e8ba',
  services: '2b4d670f72f0491abc75b5a53da048ed',
  sets: 'e7f712cfe6d5430bbcf3d9cd90168942',
  requests: 'd408d04660744e3c991d4bae6b2eca92',
  log: '7cac6c189b694912a96644e6c89563c0',
  polls: '4270dd1d929281bbb647d83dd4fbfcb6',
  wishes: '4270dd1d9292816eb677c03872ca044b',
};
const ROLES = ['Барабани', 'Бас', 'Клавіші', 'Електрогітара', 'Акустична гітара', 'Вокал', 'Звук'];
const WINDOW_DAYS = 90;

/* ---------- Notion ---------- */
async function notion(method, path, body, attempt = 0) {
  const res = await fetch(NOTION_API + path, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.NOTION_TOKEN}`,
      'Notion-Version': '2022-06-28',
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 429 && attempt < 4) {
    const wait = (Number(res.headers.get('retry-after')) || 1) * 1000;
    await new Promise((r) => setTimeout(r, wait));
    return notion(method, path, body, attempt + 1);
  }
  if (!res.ok) throw new Error(`Notion ${method} ${path} → ${res.status}: ${await res.text()}`);
  return res.json();
}

async function queryAll(dbId, filter, sorts) {
  const out = [];
  let cursor;
  do {
    const body = { page_size: 100 };
    if (filter) body.filter = filter;
    if (sorts) body.sorts = sorts;
    if (cursor) body.start_cursor = cursor;
    const r = await notion('POST', `/databases/${dbId}/query`, body);
    out.push(...r.results);
    cursor = r.has_more ? r.next_cursor : null;
  } while (cursor);
  return out;
}

const text = (p) => ((p && (p.rich_text || p.title)) || []).map((t) => t.plain_text).join('');
const rel = (p) => ((p && p.relation) || []).map((r) => r.id.replace(/-/g, ''));
const nid = (id) => String(id).replace(/-/g, '');
const richText = (str) => {
  const chunks = [];
  for (let i = 0; i < str.length; i += 1900) chunks.push({ type: 'text', text: { content: str.slice(i, i + 1900) } });
  return chunks;
};
function parseJson(s) {
  if (!s) return null;
  try { return JSON.parse(s); } catch { return null; }
}

// Тема, проповідник і репетиція: необов'язкові. Пишемо лише те, що прийшло в запиті.
const ABOUT = { theme: ['Тема', 160], preacher: ['Проповідник', 80], rehPlace: ['Місце репетиції', 120], rehNote: ['Опис репетиції', 500] };

// Час репетиції віддаємо як київський «РРРР-ММ-ДДTГГ:ХХ», хоч би в якій зоні його внесли в Notion.
function kyivTime(start) {
  if (!start) return '';
  if (!/(Z|[+-]\d\d:\d\d)$/.test(start)) return start.slice(0, 16);
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(start)).replace(' ', 'T');
}
function aboutProps(body) {
  const props = {}, values = {};
  for (const [key, [name, max]] of Object.entries(ABOUT)) {
    if (typeof body[key] !== 'string') continue;
    const flat = key === 'rehNote' ? body[key].replace(/[^\S\n]+/g, ' ') : body[key].replace(/\s+/g, ' ');
    values[key] = flat.trim().slice(0, max);
    props[name] = { rich_text: richText(values[key]) };
  }
  if (body.rehAt === '' || /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(body.rehAt)) {
    values.rehAt = body.rehAt;
    props['Репетиція'] = { date: body.rehAt ? { start: body.rehAt + ':00', time_zone: 'Europe/Kyiv' } : null };
  }
  return { props, values };
}

/* ---------- Кеш у пам'яті інстансу ---------- */
const store = new Map();
function cached(key, ttlMs, fn) {
  const hit = store.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return hit.p;
  const p = fn().catch((e) => { store.delete(key); throw e; });
  store.set(key, { t: Date.now(), p });
  return p;
}
const invalidate = (...keys) => keys.forEach((k) => store.delete(k));

/* ---------- Telegram ---------- */
function verifyInitData(initData) {
  if (!initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const check = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(process.env.BOT_TOKEN || '').digest();
  const calc = crypto.createHmac('sha256', secret).update(check).digest('hex');
  const a = Buffer.from(calc), b = Buffer.from(hash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const age = Date.now() / 1000 - Number(params.get('auth_date') || 0);
  if (age > 24 * 3600) return null;
  try { return JSON.parse(params.get('user')); } catch { return null; }
}

function authUser(req) {
  const init = req.headers['x-init-data'];
  const user = verifyInitData(init);
  if (user) return user;
  if (!init && process.env.DEV_CHAT_ID) return { id: Number(process.env.DEV_CHAT_ID) };
  return null;
}

const adminIds = () => (process.env.ADMIN_CHAT_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);

/* ---------- Дані ---------- */
// Перший файл з колонки «Фото» (завантажений у Notion або зовнішнє посилання)
function photoOf(prop) {
  const f = prop && prop.files && prop.files[0];
  if (!f) return '';
  return (f.file && f.file.url) || (f.external && f.external.url) || '';
}

function loadPeople() {
  return cached('people', 5 * 60e3, async () => {
    const pages = await queryAll(DB.people);
    const map = new Map();
    for (const pg of pages) {
      const p = pg.properties;
      map.set(nid(pg.id), {
        id: nid(pg.id), name: text(p["Ім'я"]), chatId: text(p.chat_id).trim(),
        active: !!(p['Активний'] && p['Активний'].checkbox),
        seeAll: !!(p['Бачить усе'] && p['Бачить усе'].checkbox),
        photo: photoOf(p['Фото']),
        lastSeen: (p['Остання активність'] && p['Остання активність'].date && p['Остання активність'].date.start) || '',
      });
    }
    return map;
  });
}

// Фіксуємо, що людина відкрила застосунок. Пишемо в Notion не частіше, ніж раз на 10 хвилин.
async function touchVisit(me) {
  const prev = me.lastSeen;
  if (prev && Date.now() - Date.parse(prev) < 10 * 60e3) return;
  me.lastSeen = new Date().toISOString();
  try {
    await notion('PATCH', `/pages/${me.id}`, { properties: { 'Остання активність': { date: { start: me.lastSeen } } } });
  } catch (e) {
    me.lastSeen = prev;
    console.error('touchVisit', e.message);
  }
}

function noteKey(s) {
  s = (s || '').trim();
  if (/^Hm/.test(s)) s = 'Bm' + s.slice(2);
  s = s.replace(/^С/, 'C').replace(/^А/, 'A').replace(/^Е/, 'E').replace(/^В/, 'B').replace(/^Н/, 'B');
  const m = /^([A-G])([#b]?)(m?)/.exec(s);
  return m ? m[1] + m[2] + m[3] : '';
}

// «4:35» або «1:02:10» → секунди; порожнє чи незрозуміле → 0
function parseDur(str) {
  const m = /^\s*(?:(\d+):)?(\d{1,2}):(\d{2})\s*$/.exec(str || '');
  return m ? (Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3])) : 0;
}

// Елементи сет-листа: пісня {t:'song',id,k,v}, пункт {t:'mom',x}, коментар {t:'note',x}.
// Старий формат {id,k} читається як пісня. З known (Set id пісень) невідомі пісні відкидаються.
// Старі записи сет-листів містять імена до перейменування в базі «Люди»: Аня → Аня Г., Анна → Аня Л. (дівоче прізвище Ш., у сет-листах могло зустрічатися «Аня Ш.»)
const LEGACY_NAMES = { 'Аня': 'Аня Г.', 'Анна': 'Аня Л.', 'Аня Ш.': 'Аня Л.', 'Аня Ш': 'Аня Л.' };
function cleanItems(items, known) {
  const out = [];
  for (const x of Array.isArray(items) ? items : []) {
    if (!x || typeof x !== 'object') continue;
    if (x.t === 'mom' || x.t === 'note') {
      const t = String(x.x || '').trim().slice(0, 200);
      if (t) out.push({ t: x.t, x: t });
      continue;
    }
    const id = nid(String(x.id || ''));
    if (known ? !known.has(id) : !id) continue;
    const it = { t: 'song', id, k: String(x.k || '').slice(0, 4) };
    let v = String(x.v || '').trim().slice(0, 60);
    v = LEGACY_NAMES[v] || v;
    if (v) it.v = v;
    out.push(it);
  }
  return out;
}

// Чисте посилання на відео: без службових параметрів, але з позначкою часу, якщо була
function ytUrl(u) {
  try {
    const x = new URL(u);
    const id = x.hostname === 'youtu.be' ? x.pathname.slice(1) : x.searchParams.get('v');
    if (!id) return u;
    const t = (x.searchParams.get('t') || '').replace(/s$/, '');
    return `https://youtu.be/${id}${/^\d+$/.test(t) && t !== '0' ? `?t=${t}` : ''}`;
  } catch { return u; }
}

// Матеріали пісні: усі непорожні поля типів «URL», «Файли» та «Текст», яких немає в списку службових.
// Нове поле в Notion автоматично стає матеріалом. Порядок: YouTube, Multitracks, Rehearsal mix, далі за алфавітом, «Інші лінки» і «Нотатки» в кінці.
const NOT_MATERIAL = new Set(['Назва', 'Тип', 'Статус', 'Оригінальна тональність', 'Наша тональність', 'Тональності вокалістів', 'BPM', 'Розмір',
  'Тривалість', 'Виконавець', 'Обкладинка', 'Акорди', 'Бридж', 'Переклад', 'Структура', 'Сет-лист']);
const MAT_FIRST = ['YouTube', 'Multitracks', 'Rehearsal mix'];
const MAT_LAST = ['Інші лінки', "Зв'язки", 'Нотатки'];
const URL_ONLY = /^https?:\/\/\S+$/;
function materialsOf(p) {
  const out = [];
  for (const [name, prop] of Object.entries(p)) {
    if (NOT_MATERIAL.has(name)) continue;
    if (prop.type === 'url') {
      if (prop.url) out.push({ name, links: [{ url: prop.url }] });
    } else if (prop.type === 'files') {
      const links = (prop.files || []).map((f) => ({ url: (f.file && f.file.url) || (f.external && f.external.url) || '', label: f.name || '' })).filter((x) => x.url);
      if (links.length) out.push({ name, links });
    } else if (prop.type === 'rich_text') {
      const t = text(prop).trim();
      if (!t) continue;
      out.push(URL_ONLY.test(t) ? { name, links: [{ url: t }] } : { name, text: t });
    }
  }
  const rank = (n) => (MAT_FIRST.includes(n) ? MAT_FIRST.indexOf(n) - 100 : MAT_LAST.includes(n) ? MAT_LAST.indexOf(n) + 100 : 0);
  return out.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name, 'uk'));
}

function loadSongs() {
  return cached('songs', 2 * 60e3, async () => {
    const pages = await queryAll(DB.songs);
    return pages.map((pg) => {
      const p = pg.properties;
      const origRaw = text(p['Оригінальна тональність']), ourRaw = text(p['Наша тональність']);
      const orig = noteKey(origRaw) || noteKey(ourRaw);
      const our = noteKey(ourRaw) || noteKey(origRaw);
      return {
        id: nid(pg.id),
        title: text(p['Назва']),
        type: p['Тип'].select ? p['Тип'].select.name : '',
        status: p['Статус'].select ? p['Статус'].select.name : '',
        orig, our,
        keysBy: text(p['Тональності вокалістів']),
        origRaw, ourRaw,
        mt: p.Multitracks.url || '',
        yt: p.YouTube.url || '',
        reh: p['Rehearsal mix'].url || '',
        vit: text(p['Партії Віталік']),
        links: text(p['Інші лінки']),
        related: text(p["Зв'язки"]),
        notes: text(p['Нотатки']),
        artist: text(p['Виконавець']).trim(),
        materials: materialsOf(p),
        cover: (p['Обкладинка'] && p['Обкладинка'].url) || '',
        dur: parseDur(text(p['Тривалість'])),
        bpm: (p.BPM && p.BPM.number) || 0,
        meter: text(p['Розмір']).trim(),
        hasChords: text(p['Акорди']).trim().length > 0,
      };
    });
  });
}

const mapSetRow = (pg) => {
  const p = pg.properties;
  return {
    id: nid(pg.id),
    created: pg.created_time,
    song: rel(p['Пісня'])[0],
    service: rel(p['Служіння'])[0],
    leads: rel(p['Лід-вокал']),
    key: text(p['Тональність']),
    link: (p['Посилання'] && p['Посилання'].url) || '',
  };
};

/* ---------- Журнал розсилки ---------- */
// entries: [{ name, kind: Публікація|Апдейт|Нагадування, svc, date, result: Надіслано|Помилка|Немає chat_id, error }]. Збій журналу ніколи не ламає розсилку.
async function logDelivery(entries) {
  const rt = (t) => ({ rich_text: t ? [{ type: 'text', text: { content: String(t).slice(0, 1900) } }] : [] });
  try {
    for (let i = 0; i < entries.length; i += 3) {
      await Promise.all(entries.slice(i, i + 3).map((e) => notion('POST', '/pages', {
        parent: { database_id: DB.log },
        properties: {
          'Одержувач': { title: [{ type: 'text', text: { content: String(e.name || '—').slice(0, 200) } }] },
          'Подія': { select: { name: e.kind } },
          'Служіння': rt(e.svc), 'Дата служіння': rt(e.date),
          'Результат': { select: { name: e.result } }, 'Помилка': rt(e.error),
        },
      })));
    }
  } catch (e) { console.error('log delivery', e); }
}

async function loadDeliveries(limit = 100) {
  const r = await notion('POST', `/databases/${DB.log}/query`, { page_size: limit, sorts: [{ timestamp: 'created_time', direction: 'descending' }] });
  return (r.results || []).map((pg) => {
    const p = pg.properties;
    return {
      at: pg.created_time, name: text(p['Одержувач']), kind: p['Подія'].select ? p['Подія'].select.name : '',
      svc: text(p['Служіння']), date: text(p['Дата служіння']),
      result: p['Результат'].select ? p['Результат'].select.name : '', error: text(p['Помилка']),
    };
  });
}

function loadSetRows() {
  return cached('rows', 10 * 60e3, async () => (await queryAll(DB.sets)).map(mapSetRow));
}

// Лише рядки конкретних служінь: швидко, на відміну від повного завантаження історії
async function loadSetRowsFor(serviceIds) {
  if (!serviceIds.length) return [];
  const filter = serviceIds.length === 1
    ? { property: 'Служіння', relation: { contains: serviceIds[0] } }
    : { or: serviceIds.map((id) => ({ property: 'Служіння', relation: { contains: id } })) };
  return (await queryAll(DB.sets, filter)).map(mapSetRow);
}

async function loadSetRowsOfSong(songId) {
  return (await queryAll(DB.sets, { property: 'Пісня', relation: { contains: songId } })).map(mapSetRow);
}

function parseService(pg) {
  const p = pg.properties;
  return {
    id: nid(pg.id),
    name: text(p['Назва']),
    date: p['Дата'].date ? p['Дата'].date.start.slice(0, 10) : null,
    type: p['Тип'].select ? p['Тип'].select.name : '',
    leadIds: rel(p['Лід-вокал']),
    roles: ROLES.map((r) => ({ role: r, ids: rel(p[r]) })),
    theme: text(p['Тема']).trim(),
    preacher: text(p['Проповідник']).trim(),
    rehAt: kyivTime(p['Репетиція'] && p['Репетиція'].date && p['Репетиція'].date.start),
    rehPlace: text(p['Місце репетиції']).trim(),
    rehNote: text(p['Опис репетиції']).trim(),
    draft: parseJson(text(p['Сет-лист (чернетка)'])),
    published: parseJson(text(p['Сет-лист (опублікований)'])),
  };
}

const isoDay = (d) => d.toISOString().slice(0, 10);
function loadWindow() {
  return cached('window', 15e3, async () => {
    const today = new Date();
    const end = new Date(today.getTime() + WINDOW_DAYS * 86400e3);
    const pages = await queryAll(
      DB.services,
      { and: [
        { property: 'Дата', date: { on_or_after: isoDay(today) } },
        { property: 'Дата', date: { on_or_before: isoDay(end) } },
      ] },
      [{ property: 'Дата', direction: 'ascending' }],
    );
    return pages.map(parseService);
  });
}

function loadAllServices() {
  return cached('servicesAll', 10 * 60e3, async () => (await queryAll(DB.services)).map(parseService));
}

function loadServicesLite() {
  return cached('servicesLite', 10 * 60e3, async () => {
    const pages = await queryAll(DB.services);
    return new Map(pages.map((pg) => {
      const s = parseService(pg);
      return [s.id, { date: s.date, name: s.name, leadIds: s.leadIds, peopleIds: [...new Set([...s.leadIds, ...s.roles.flatMap((r) => r.ids)])] }];
    }));
  });
}

/* ---------- Запити доступу ---------- */
const seenAttempts = new Map();
// Фіксуємо, що незареєстрована людина відкрила застосунок. Не частіше за раз на годину на людину.
async function recordAccessRequest(user) {
  const tg = String(user.id);
  if (seenAttempts.has(tg) && Date.now() - seenAttempts.get(tg) < 3600e3) return;
  if (seenAttempts.size > 500) return;
  seenAttempts.set(tg, Date.now());
  try {
    const found = await queryAll(DB.requests, { property: 'Telegram ID', rich_text: { equals: tg } });
    const now = new Date().toISOString();
    if (found.length) {
      const pg = found[0];
      if (pg.properties['Статус'].select && pg.properties['Статус'].select.name === 'Відхилено') return;
      await notion('PATCH', `/pages/${pg.id}`, { properties: {
        'Спроб': { number: ((pg.properties['Спроб'].number) || 0) + 1 },
        'Остання спроба': { date: { start: now } },
      } });
      return;
    }
    const name = [user.first_name, user.last_name].filter(Boolean).join(' ').trim() || tg;
    await notion('POST', '/pages', {
      parent: { database_id: DB.requests },
      properties: {
        "Ім'я": { title: [{ type: 'text', text: { content: name.slice(0, 200) } }] },
        'Telegram ID': { rich_text: [{ type: 'text', text: { content: tg } }] },
        'Telegram нік': { rich_text: user.username ? [{ type: 'text', text: { content: user.username } }] : [] },
        'Статус': { select: { name: 'Новий' } },
        'Спроб': { number: 1 },
        'Остання спроба': { date: { start: now } },
      },
    });
  } catch (e) {
    seenAttempts.delete(tg);
    console.error('recordAccessRequest', e.message);
  }
}

async function loadRequests() {
  const pages = await queryAll(DB.requests, { property: 'Статус', select: { equals: 'Новий' } });
  return pages.map((pg) => {
    const p = pg.properties;
    return {
      id: nid(pg.id), name: text(p["Ім'я"]), tgId: text(p['Telegram ID']), nick: text(p['Telegram нік']),
      attempts: p['Спроб'].number || 1, last: (p['Остання спроба'].date && p['Остання спроба'].date.start) || pg.created_time,
    };
  }).sort((a, b) => b.last.localeCompare(a.last));
}

async function resolveRequest(id, approve) {
  const pg = await notion('GET', `/pages/${id}`);
  const p = pg.properties;
  if (pg.parent.database_id.replace(/-/g, '') !== DB.requests) throw new Error('not a request');
  if (approve) {
    const nick = text(p['Telegram нік']);
    await notion('POST', '/pages', {
      parent: { database_id: DB.people },
      properties: {
        "Ім'я": { title: [{ type: 'text', text: { content: text(p["Ім'я"]).slice(0, 200) } }] },
        chat_id: { rich_text: [{ type: 'text', text: { content: text(p['Telegram ID']) } }] },
        'Telegram нік': { rich_text: nick ? [{ type: 'text', text: { content: nick } }] : [] },
        'Активний': { checkbox: true },
      },
    });
    invalidate('people');
  }
  await notion('PATCH', `/pages/${id}`, { properties: { 'Статус': { select: { name: approve ? 'Додано' : 'Відхилено' } } } });
}

// Стан сет-листа служіння: empty | draft | changed | published
function setlistState(svc, rows) {
  const songsOf = (a) => (a || []).filter((x) => x.t === 'song').length;
  let pub = svc.published ? cleanItems(svc.published) : null;
  if (!pub) pub = (rows || []).map((r) => ({ t: 'song', id: r.song, k: r.key }));
  const draft = svc.draft ? cleanItems(svc.draft) : null;
  const n = songsOf(pub);
  if (!n) return { state: songsOf(draft) ? 'draft' : 'empty', songs: songsOf(draft), dur: 0 };
  return { state: draft && JSON.stringify(draft) !== JSON.stringify(pub) ? 'changed' : 'published', songs: n };
}

// Статистика репертуару й команди за минулі служіння (days днів до сьогодні)
function computeStats({ rows, services, songs, people, today = new Date(), days = 90 }) {
  const iso = (d) => d.toISOString().slice(0, 10);
  const to = iso(today), from = iso(new Date(today.getTime() - days * 864e5)), stale = iso(new Date(today.getTime() - 56 * 864e5));
  const live = songs.filter((s) => s.status !== 'Архів');
  const plays = new Map();
  const perService = new Map();
  for (const r of rows) {
    const sv = services.get(r.service);
    if (!sv || !sv.date || sv.date > to) continue;
    const e = plays.get(r.song) || { n: 0, last: '' };
    e.n++; if (sv.date > e.last) e.last = sv.date;
    plays.set(r.song, e);
    perService.set(r.service, (perService.get(r.service) || 0) + 1);
  }
  const named = (s) => ({ id: s.id, title: s.title });
  const top = live.filter((s) => plays.has(s.id)).sort((a, b) => plays.get(b.id).n - plays.get(a.id).n || a.title.localeCompare(b.title, 'uk')).slice(0, 10)
    .map((s) => ({ ...named(s), n: plays.get(s.id).n, last: plays.get(s.id).last }));
  const old = live.filter((s) => plays.has(s.id) && plays.get(s.id).last < stale).sort((a, b) => plays.get(a.id).last.localeCompare(plays.get(b.id).last)).slice(0, 15)
    .map((s) => ({ ...named(s), last: plays.get(s.id).last }));
  const never = live.filter((s) => !plays.has(s.id)).map(named);
  const winCounts = [...perService.entries()].filter(([id]) => { const d = services.get(id).date; return d >= from; }).map(([, n]) => n);
  const rep = { days, services: winCounts.length, avgSongs: winCounts.length ? Math.round(winCounts.reduce((a, b) => a + b, 0) / winCounts.length * 10) / 10 : 0, top, old, never };

  const team = new Map([...people.values()].map((p) => [p.id, { id: p.id, name: p.name, active: p.active, registered: /^\d+$/.test(p.chatId), served: 0, led: 0, sang: 0 }]));
  for (const [sid, sv] of services) {
    if (!sv.date || sv.date < from || sv.date > to) continue;
    for (const id of sv.peopleIds || []) if (team.has(id)) team.get(id).served++;
    for (const id of sv.leadIds || []) if (team.has(id)) team.get(id).led++;
  }
  for (const r of rows) {
    const sv = services.get(r.service);
    if (!sv || !sv.date || sv.date < from || sv.date > to) continue;
    for (const id of r.leads || []) if (team.has(id)) team.get(id).sang++;
  }
  const members = [...team.values()].filter((p) => p.active || p.served || p.sang)
    .sort((a, b) => b.served - a.served || b.sang - a.sang || a.name.localeCompare(b.name, 'uk'));
  return { rep, team: { days, members } };
}

/* ---------- Відповіді ---------- */
async function currentPerson(req) {
  const user = authUser(req);
  if (!user) return { error: [401, { error: 'unauthorized' }] };
  const people = await loadPeople();
  const me = [...people.values()].find((p) => p.chatId === String(user.id));
  if (!me) {
    await recordAccessRequest(user);
    return { error: [403, { error: 'not_registered', chatId: String(user.id) }] };
  }
  const isAdmin = adminIds().includes(String(user.id));
  return { me, people, isAdmin, seeAll: isAdmin || !!me.seeAll };
}

const lineupOf = (svc, people) => {
  const names = (ids) => ids.map((i) => (people.get(i) || {}).name).filter(Boolean);
  const known = (ids) => ids.filter((i) => people.get(i) && people.get(i).name);
  return svc.roles.map((r) => ({ role: r.role, names: names(r.ids), ids: known(r.ids), lead: r.role === 'Вокал' ? names(r.ids.filter((i) => svc.leadIds.includes(i))) : [] }))
    .filter((r) => r.names.length);
};

// Минуле служіння для історії: склад і опублікований сет-лист, лише для перегляду. Бачать усі з бази.
function toHistory(svc, ctx, rows) {
  const { people } = ctx;
  const linkBy = new Map((rows || []).filter((r) => r.link).map((r) => [r.song, r.link]));
  const names = (ids) => ids.map((i) => (people.get(i) || {}).name).filter(Boolean);
  let published = svc.published;
  if (!published) {
    published = (rows || []).slice().sort((a, b) => a.created.localeCompare(b.created)).map((r) => ({ t: 'song', id: r.song, k: r.key, v: names(r.leads)[0] || '' }));
  }
  return {
    id: svc.id, date: svc.date, name: svc.name, type: svc.type, past: true, mine: false, isLead: false, canEdit: false,
    lead: names(svc.leadIds), leadIds: svc.leadIds.filter((i) => people.get(i) && people.get(i).name),
    lineup: lineupOf(svc, people),
    published: cleanItems(published).map((it) => (it.t === 'song' && linkBy.get(it.id) ? { ...it, link: linkBy.get(it.id) } : it)),
  };
}

function toClient(svc, ctx, rowsByService) {
  const { me, people, isAdmin } = ctx;
  const seeAll = isAdmin || !!ctx.seeAll;
  const mine = svc.leadIds.includes(me.id) || svc.roles.some((r) => r.ids.includes(me.id));
  const isLead = svc.leadIds.includes(me.id);
  const canEdit = isLead || isAdmin;
  const names = (ids) => ids.map((i) => (people.get(i) || {}).name).filter(Boolean);
  const out = {
    id: svc.id, date: svc.date, name: svc.name, type: svc.type,
    lead: names(svc.leadIds), leadIds: svc.leadIds.filter((i) => people.get(i) && people.get(i).name), mine, isLead, canEdit,
    theme: svc.theme || '', preacher: svc.preacher || '',
    rehAt: svc.rehAt || '', rehPlace: svc.rehPlace || '', rehNote: svc.rehNote || '',
  };
  if (!mine && !seeAll) return out;
  const known = (ids) => ids.filter((i) => people.get(i) && people.get(i).name);
  out.lineup = lineupOf(svc, people);
  let published = svc.published;
  if (!published) {
    const rows = (rowsByService.get(svc.id) || []).slice().sort((a, b) => a.created.localeCompare(b.created));
    published = rows.length ? rows.map((r) => ({ t: 'song', id: r.song, k: r.key, v: names(r.leads)[0] || '' })) : null;
  }
  out.vocalists = [...new Set([...names(svc.leadIds), ...names((svc.roles.find((r) => r.role === 'Вокал') || { ids: [] }).ids)])];
  out.published = cleanItems(published);
  if (canEdit) {
    out.draft = svc.draft ? cleanItems(svc.draft) : out.published;
    out.hasChanges = JSON.stringify(out.draft) !== JSON.stringify(out.published);
  }
  return out;
}

const groupBy = (arr, f) => {
  const m = new Map();
  for (const x of arr) { const k = f(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
};

module.exports = {
  DB, ROLES, notion, queryAll, text, rel, nid, richText, parseJson, cached, invalidate,
  logDelivery, loadDeliveries, verifyInitData, authUser, adminIds, loadPeople, loadSongs, loadSetRows, loadSetRowsFor, loadSetRowsOfSong, loadWindow, loadServicesLite,
  currentPerson, toClient, groupBy, noteKey, parseDur, materialsOf, aboutProps, cleanItems, ytUrl, photoOf, touchVisit, loadAllServices, toHistory, loadRequests, resolveRequest, setlistState, computeStats,
};
