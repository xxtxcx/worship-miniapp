'use strict';
const L = require('./_lib');
const B = require('./_bot');

// Збори побажань: адмін створює голосування по датах, команда відповідає «хочу / можу / вихідний».
const VALUES = ['y', 'k', 'n'];
const MONTHS = ['січень', 'лютий', 'березень', 'квітень', 'травень', 'червень', 'липень', 'серпень', 'вересень', 'жовтень', 'листопад', 'грудень'];
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const rt = (s) => ({ rich_text: s ? L.richText(String(s)) : [] });
const text = (p) => ((p && (p.rich_text || p.title)) || []).map((t) => t.plain_text).join('');
const json = (s, d) => { try { return JSON.parse(s) || d; } catch { return d; } };

const mapPoll = (pg) => {
  const p = pg.properties;
  return {
    id: L.nid(pg.id), title: text(p['Назва']), dates: json(text(p['Дати']), []),
    deadline: (p['Дедлайн'].date && p['Дедлайн'].date.start) || '',
    closed: !!(p['Статус'].select && p['Статус'].select.name === 'Закритий'),
    notified: !!p['Сповіщено'].checkbox,
  };
};
const isOpen = (poll, today = B.todayKyiv()) => !poll.closed && today <= poll.deadline;

// Останні кілька зборів, найновіший перший
async function loadPolls(limit = 3) {
  const r = await L.notion('POST', `/databases/${L.DB.polls}/query`, { page_size: limit, sorts: [{ timestamp: 'created_time', direction: 'descending' }] });
  return (r.results || []).map(mapPoll);
}
async function loadAnswers(pollId) {
  const pages = await L.queryAll(L.DB.wishes, { property: 'Збір', rich_text: { equals: pollId } });
  return pages.map((pg) => {
    const p = pg.properties;
    return { page: L.nid(pg.id), person: text(p['Людина']), answers: json(text(p['Відповіді']), {}), comment: text(p['Коментар']) };
  });
}

const team = (people) => [...people.values()].filter((p) => p.name && p.active);
const waitingOf = (people, answers) => { const done = new Set(answers.map((a) => a.person)); return team(people).filter((p) => !done.has(p.id)); };

function summaryText(poll, people, answers, head) {
  const waiting = waitingOf(people, answers), all = team(people).length;
  return `${head}\n🗳 ${poll.title}\nВідповіли ${all - waiting.length} з ${all}`
    + (waiting.length ? `\nНе відповіли: ${waiting.map((p) => p.name).join(', ')}` : '') + '\n\nДеталі: вкладка «Графік» у застосунку.';
}
async function notifyAdmins(poll, people, answers, head) {
  const msg = summaryText(poll, people, answers, head);
  for (const a of L.adminIds()) await B.send(a, msg, B.webButton('Переглянути'));
  await L.notion('PATCH', `/pages/${poll.id}`, { properties: { 'Сповіщено': { checkbox: true } } });
}

// Щоденний cron: після дедлайну закриваємо збір і один раз повідомляємо адмінам
async function closeExpired(people, today = B.todayKyiv()) {
  for (const poll of await loadPolls()) {
    if (poll.closed || !poll.deadline || today <= poll.deadline) continue;
    await L.notion('PATCH', `/pages/${poll.id}`, { properties: { 'Статус': { select: { name: 'Закритий' } } } });
    if (!poll.notified) await notifyAdmins(poll, people, await loadAnswers(poll.id), '⏰ Дедлайн побажань минув');
  }
}

async function state(ctx) {
  const polls = await loadPolls();
  const poll = polls[0] || null;
  if (!poll) return { poll: null };
  const all = await Promise.all((ctx.isAdmin ? polls : [poll]).map((p) => loadAnswers(p.id)));
  const mine = all[0].find((a) => a.person === ctx.me.id);
  const out = {
    poll: { id: poll.id, title: poll.title, dates: poll.dates, deadline: poll.deadline, open: isOpen(poll) },
    mine: mine ? { answers: mine.answers, comment: mine.comment } : null,
  };
  if (ctx.isAdmin) {
    const byDate = {};
    // від старішого до новішого, щоб свіжіші відповіді перекривали попередні
    for (let i = polls.length - 1; i >= 0; i--) {
      for (const d of polls[i].dates) byDate[d.d] = { votes: Object.fromEntries(all[i].filter((a) => a.answers[d.d]).map((a) => [a.person, a.answers[d.d]])), notes: Object.fromEntries(all[i].filter((a) => a.comment).map((a) => [a.person, a.comment])) };
    }
    out.admin = {
      byDate, total: team(ctx.people).length,
      waiting: waitingOf(ctx.people, all[0]).map((p) => p.id),
      comments: all[0].filter((a) => a.comment).map((a) => ({ id: a.person, text: a.comment })),
    };
  }
  return out;
}

const shareLink = () => {
  if (!process.env.MINIAPP_LINK) return '';
  const u = new URL(process.env.MINIAPP_LINK);
  u.searchParams.set('startapp', 'wish');
  return u.toString();
};
const button = () => (shareLink() ? { reply_markup: { inline_keyboard: [[{ text: 'Проголосувати', url: shareLink() }]] } } : {});
const askText = (poll) => `🗳 ${poll.title}\nВідміть, коли хочеш служити, а коли вихідний.\n⏳ До ${B.fmtDate(poll.deadline)} включно.`;

module.exports = async (req, res) => {
  try {
    const ctx = await L.currentPerson(req);
    if (ctx.error) return res.status(ctx.error[0]).json(ctx.error[1]);
    if (req.method === 'GET') return res.status(200).json(await state(ctx));
    if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
    const b = req.body || {};

    if (b.action === 'vote') {
      const poll = (await loadPolls(1))[0];
      if (!poll || poll.id !== b.pollId || !isOpen(poll)) return res.status(409).json({ error: 'closed', message: 'Голосування вже закрите' });
      const answers = {};
      for (const d of poll.dates) {
        const v = b.answers && b.answers[d.d];
        if (!VALUES.includes(v)) return res.status(400).json({ error: 'incomplete', message: 'Відмітьте всі дати' });
        answers[d.d] = v;
      }
      const comment = String(b.comment || '').trim().slice(0, 500);
      const existing = await loadAnswers(poll.id);
      const mine = existing.find((a) => a.person === ctx.me.id);
      const props = {
        'Назва': { title: [{ type: 'text', text: { content: `${ctx.me.name} — ${poll.title}`.slice(0, 200) } }] },
        'Збір': rt(poll.id), 'Людина': rt(ctx.me.id), 'Відповіді': rt(JSON.stringify(answers)), 'Коментар': rt(comment),
      };
      if (mine) await L.notion('PATCH', `/pages/${mine.page}`, { properties: props });
      else await L.notion('POST', '/pages', { parent: { database_id: L.DB.wishes }, properties: props });
      const now = [...existing.filter((a) => a.person !== ctx.me.id), { person: ctx.me.id, answers, comment }];
      if (!poll.notified && !waitingOf(ctx.people, now).length) {
        try { await notifyAdmins(poll, ctx.people, now, '✅ Відповіли всі'); } catch (e) { console.error('notify poll', e); }
      }
      return res.status(200).json(await state(ctx));
    }

    if (!ctx.isAdmin) return res.status(403).json({ error: 'forbidden' });

    if (b.action === 'create') {
      const today = B.todayKyiv();
      const seen = new Set();
      const dates = (Array.isArray(b.dates) ? b.dates : []).filter((x) => x && isDate(x.d) && !seen.has(x.d) && seen.add(x.d))
        .map((x) => ({ d: x.d, t: String(x.t || '').slice(0, 60) })).sort((a, c) => a.d.localeCompare(c.d));
      if (!dates.length || dates.length > 31) return res.status(400).json({ error: 'bad_dates', message: 'Оберіть дати' });
      if (!isDate(b.deadline) || b.deadline < today) return res.status(400).json({ error: 'bad_deadline', message: 'Дедлайн не може бути в минулому' });
      for (const p of await loadPolls()) if (!p.closed) await L.notion('PATCH', `/pages/${p.id}`, { properties: { 'Статус': { select: { name: 'Закритий' } } } });
      const title = `Побажання на ${MONTHS[+dates[0].d.slice(5, 7) - 1]}`;
      await L.notion('POST', '/pages', { parent: { database_id: L.DB.polls }, properties: {
        'Назва': { title: [{ type: 'text', text: { content: title } }] }, 'Дати': rt(JSON.stringify(dates)),
        'Дедлайн': { date: { start: b.deadline } }, 'Статус': { select: { name: 'Відкритий' } }, 'Сповіщено': { checkbox: false },
      } });
      return res.status(200).json(await state(ctx));
    }

    const poll = (await loadPolls(1))[0];
    if (!poll) return res.status(404).json({ error: 'no_poll' });

    if (b.action === 'close') {
      await L.notion('PATCH', `/pages/${poll.id}`, { properties: { 'Статус': { select: { name: 'Закритий' } } } });
      return res.status(200).json(await state(ctx));
    }
    if (!isOpen(poll)) return res.status(409).json({ error: 'closed', message: 'Голосування вже закрите' });

    if (b.action === 'share') {
      const result = { type: 'article', id: `poll-${Date.now()}`, title: poll.title, description: 'Голосування', input_message_content: { message_text: askText(poll) }, ...button() };
      const r = await B.tg('savePreparedInlineMessage', { user_id: L.authUser(req).id, result, allow_user_chats: true, allow_group_chats: true, allow_bot_chats: false, allow_channel_chats: false });
      if (!r.ok) return res.status(502).json({ error: 'telegram', message: r.description || 'Telegram' });
      return res.status(200).json({ id: r.result.id });
    }
    if (b.action === 'remind') {
      const waiting = waitingOf(ctx.people, await loadAnswers(poll.id));
      const entries = [];
      for (const p of waiting) {
        const e = { name: p.name, kind: 'Побажання', svc: poll.title, date: '', result: 'Надіслано', error: '' };
        if (!p.chatId) e.result = 'Немає chat_id';
        else {
          try {
            const r = await B.send(p.chatId, `👋 ${p.name}, ще чекаємо на твої побажання!\n\n${askText(poll)}`, button());
            if (!r.ok) { e.result = 'Помилка'; e.error = r.description || 'помилка Telegram'; }
          } catch (err) { e.result = 'Помилка'; e.error = String(err.message || err).slice(0, 200); }
        }
        entries.push(e);
      }
      await L.logDelivery(entries);
      return res.status(200).json({ sent: entries.filter((e) => e.result === 'Надіслано').length, total: entries.length });
    }
    return res.status(400).json({ error: 'bad_action' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'server', message: String(e.message || e).slice(0, 300) });
  }
};
module.exports.closeExpired = closeExpired;
