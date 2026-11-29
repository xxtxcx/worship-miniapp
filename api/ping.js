'use strict';
const L = require('./_lib');

// Фіксує, що людина відкрила застосунок (для журналу в адмінці). Викликається у фоні після завантаження.
// Тут же маршрут /api/poll (див. vercel.json): на безкоштовному Vercel не більше 12 функцій.
module.exports = async (req, res) => {
  if ((req.query && req.query.fn === 'poll') || /[?&]fn=poll/.test(req.url || '')) return require('./_poll')(req, res);
  try {
    const ctx = await L.currentPerson(req);
    if (ctx.error) return res.status(ctx.error[0]).json(ctx.error[1]);
    await L.touchVisit(ctx.me);
    res.status(200).json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'server' });
  }
};
