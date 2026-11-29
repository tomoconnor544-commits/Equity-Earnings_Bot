// Earnings Telegram bot: no dependencies, needs Node 18+
const fs = require('fs');
const KEY = process.env.FINNHUB_KEY, TOKEN = process.env.TG_TOKEN;
let CHAT = process.env.TG_CHAT;
const MODE = process.env.MODE || 'morning', DRY = !!process.env.DRY_RUN, FORCE = MODE === 'test' || process.env.FORCE === '1';

const WL = new Set(fs.readFileSync(__dirname + '/watchlist.txt', 'utf8').split('\n')
  .flatMap(l => l.split('#')[0].split(/[\s,]+/)).map(s => s.trim().toUpperCase()).filter(Boolean));

function et(off = 0) { // US Eastern calendar date, shifted by off days
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
  const d = new Date(p + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + off);
  return d.toISOString().slice(0, 10);
}
const get = (path, q = {}) => fetch(`https://finnhub.io/api/v1/${path}?` + new URLSearchParams({ ...q, token: KEY }))
  .then(r => { if (!r.ok) throw new Error(`${path} returned ${r.status}`); return r.json(); });
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const money = n => { if (n == null) return 'n/a'; const a = Math.abs(n);
  return '$' + (a >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n.toFixed(2)); };
const when = e => ({ bmo: 'before open', amc: 'after close', dmh: 'during market' }[e.hour] || 'time TBC');
function verdict(a, est, fmt) {
  if (a == null || est == null) return 'n/a';
  const s = est ? ((a - est) / Math.abs(est)) * 100 : 0;
  const tag = Math.abs(s) < 0.5 ? '➖ IN LINE' : a > est ? '✅ BEAT' : '❌ MISS';
  return `${fmt(a)} vs ${fmt(est)} est (${tag} ${s >= 0 ? '+' : ''}${s.toFixed(1)}%)`;
}
async function resultLine(e) {
  if (e.epsActual == null && e.revenueActual == null) return `⏳ <b>${e.symbol}</b>: results not posted yet (${e.date}, ${when(e)})`;
  let px = '';
  try { const q = await get('quote', { symbol: e.symbol }); if (q.c) px = `\n   Last close $${q.c.toFixed(2)} (${q.dp >= 0 ? '+' : ''}${q.dp.toFixed(2)}% regular session; after-hours move not included)`; } catch (_) {}
  return `<b>${e.symbol}</b> Q${e.quarter} ${e.year}\n   EPS: ${verdict(e.epsActual, e.epsEstimate, n => '$' + n.toFixed(2))}\n   Revenue: ${verdict(e.revenueActual, e.revenueEstimate, money)}${px}`;
}
const previewLine = e => `🔔 <b>${e.symbol}</b> (${e.date}, ${when(e)})\n   Est: EPS ${e.epsEstimate != null ? '$' + e.epsEstimate.toFixed(2) : 'n/a'} · Revenue ${money(e.revenueEstimate)}`;

async function send(text) {
  if (DRY) { console.log(text); return; }
  if (!CHAT) {
    const u = await (await fetch(`https://api.telegram.org/bot${TOKEN}/getUpdates`)).json();
    const m = (u.result || []).reverse().find(x => x.message);
    if (!m) throw new Error('No TG_CHAT set and no messages found. Send your bot a message, then set TG_CHAT.');
    CHAT = m.message.chat.id;
  }
  const parts = []; let cur = '';
  for (const l of text.split('\n')) { if ((cur + l).length > 3800) { parts.push(cur); cur = ''; } cur += l + '\n'; }
  parts.push(cur);
  for (const p of parts) {
    const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: CHAT, text: p, parse_mode: 'HTML', disable_web_page_preview: true }) });
    if (!r.ok) throw new Error('Telegram error: ' + await r.text());
  }
}

const SENT_FILE = __dirname + '/sent.json';
const readSent = () => { try { return new Set(JSON.parse(fs.readFileSync(SENT_FILE, 'utf8'))); } catch (_) { return new Set(); } };

(async () => {
  if (MODE === 'live') { // runs every few minutes: alert once per company when its actual results appear
    const T = et(0);
    const cal = (await get('calendar/earnings', { from: T, to: T })).earningsCalendar || [];
    const sent = readSent(), id = e => `${e.symbol}|${e.year}|${e.quarter}`;
    const fresh = cal.filter(e => WL.has(e.symbol) && e.epsActual != null && !sent.has(id(e))).sort((a, b) => a.symbol.localeCompare(b.symbol));
    if (!fresh.length) { console.log('Nothing new.'); return; }
    const lines = ['🚨 <b>EARNINGS JUST OUT</b>'];
    for (const e of fresh) lines.push(await resultLine(e));
    await send(lines.join('\n'));
    if (!DRY) { fresh.forEach(e => sent.add(id(e))); fs.writeFileSync(SENT_FILE, JSON.stringify([...sent].slice(-2000))); }
    return;
  }
  const all = (await get('calendar/earnings', { from: et(-1), to: et(6) })).earningsCalendar || [];
  const mine = all.filter(e => WL.has(e.symbol)).sort((a, b) => a.symbol.localeCompare(b.symbol));
  const T = et(0), Y = et(-1), M = et(1), bmo = e => e.hour === 'bmo';
  let res, pre;
  if (MODE === 'evening') { res = mine.filter(e => e.date === T && !bmo(e)); pre = []; }
  else {
    res = mine.filter(e => (e.date === T && bmo(e)) || (e.date === Y && !bmo(e)));
    pre = mine.filter(e => (e.date === T && !bmo(e)) || (e.date === M && bmo(e)));
  }
  const shown = new Set([...res, ...pre]);
  const later = mine.filter(e => e.date >= M && !shown.has(e) && MODE !== 'evening');
  const msg = [];
  if (res.length) { msg.push(`📊 <b>RESULTS</b>`); for (const e of res) msg.push(await resultLine(e)); }
  if (pre.length) msg.push('', `🗓 <b>REPORTING NEXT</b>`, ...pre.map(previewLine));
  if (later.length) {
    const g = {}; later.forEach(e => (g[e.date] = g[e.date] || []).push(e.symbol + (e.hour ? ' (' + e.hour.toUpperCase() + ')' : '')));
    msg.push('', `📆 <b>COMING UP</b>`, ...Object.keys(g).sort().map(d => `${d}: ${g[d].join(', ')}`));
  }
  if (!msg.length) { if (FORCE || MODE === 'morning') msg.push('😴 Quiet day: nothing from your watchlist reports right now.'); else return; }
  msg.push('', '<i>Dates and estimates can change; confirm with the company before trading.</i>');
  await send(msg.join('\n'));
})().catch(e => { console.error(e); process.exit(1); });
