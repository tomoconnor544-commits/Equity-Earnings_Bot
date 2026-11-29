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
  const sy = e.symbol, no = () => null;
  const [q, surp, met, rec, hist] = await Promise.all([
    get('quote', { symbol: sy }).catch(no), get('stock/earnings', { symbol: sy, limit: 4 }).catch(no),
    get('stock/metric', { symbol: sy, metric: 'all' }).catch(no), get('stock/recommendation', { symbol: sy }).catch(no),
    get('calendar/earnings', { symbol: sy, from: et(-450), to: et(0) }).catch(no)]);
  const m = (met && met.metric) || {}, H = ((hist && hist.earningsCalendar) || []).filter(x => !(x.year === e.year && x.quarter === e.quarter));
  const L = [`<b>${sy}</b> Q${e.quarter} ${e.year} (${when(e)})`,
    `   EPS: ${verdict(e.epsActual, e.epsEstimate, n => '$' + n.toFixed(2))}`,
    `   Revenue: ${verdict(e.revenueActual, e.revenueEstimate, money)}`];
  const prev = H.find(x => x.year === e.year - 1 && x.quarter === e.quarter), g = [];
  if (prev && prev.revenueActual && e.revenueActual != null) g.push(`revenue ${sg((e.revenueActual / prev.revenueActual - 1) * 100)} YoY`);
  else if (m.revenueGrowthQuarterlyYoy != null) g.push(`revenue ${sg(m.revenueGrowthQuarterlyYoy)} YoY (last filing)`);
  if (prev && prev.epsActual > 0 && e.epsActual != null) g.push(`EPS ${sg((e.epsActual / prev.epsActual - 1) * 100)} YoY`);
  if (g.length) L.push('   Growth: ' + g.join(' · '));
  if (Array.isArray(surp) && surp.length) { const b = surp.filter(x => x.actual >= x.estimate).length;
    L.push(`   EPS last ${surp.length} qtrs: ${surp.map(x => x.actual >= x.estimate ? '✅' : '❌').join('')} (${b}/${surp.length} beats)`); }
  const rh = H.filter(x => x.revenueActual != null && x.revenueEstimate != null).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 4);
  if (rh.length) L.push(`   Revenue last ${rh.length} qtrs: ${rh.map(x => x.revenueActual >= x.revenueEstimate ? '✅' : '❌').join('')} (${rh.filter(x => x.revenueActual >= x.revenueEstimate).length}/${rh.length} beats)`);
  const mg = [['gross', m.grossMarginTTM], ['operating', m.operatingMarginTTM], ['net', m.netProfitMarginTTM]].filter(x => x[1] != null);
  if (mg.length) L.push('   Margins (TTM): ' + mg.map(x => `${x[0]} ${x[1].toFixed(1)}%`).join(' · '));
  const cf = []; if (m.freeCashFlowTTM != null) cf.push(`FCF (TTM) ${money(m.freeCashFlowTTM * 1e6)}`);
  if (m.freeCashFlowPerShareTTM != null) cf.push(`FCF/share $${m.freeCashFlowPerShareTTM.toFixed(2)}`);
  if (cf.length) L.push('   Cash flow: ' + cf.join(' · '));
  const bs = []; if (m.currentRatioQuarterly != null) bs.push(`current ratio ${m.currentRatioQuarterly.toFixed(2)}`);
  const de = m['totalDebt/totalEquityQuarterly']; if (de != null) bs.push(`debt/equity ${de.toFixed(2)}`);
  if (bs.length) L.push('   Balance sheet: ' + bs.join(' · '));
  const first = (...ks) => { for (const k of ks) if (m[k] != null) return m[k]; };
  const v = [], add = (lab, val) => { if (typeof val === 'number') v.push(`${lab} ${val.toFixed(1)}`); };
  add('P/E (TTM)', first('peTTM', 'peExclExtraTTM', 'peNormalizedAnnual'));
  add('Forward P/E', first('forwardPE', 'peForwardAnnual', 'forwardPe', 'peForward'));
  add('EV/EBITDA', first('evEbitdaTTM', 'currentEv/ebitdaTTM', 'enterpriseValueOverEBITDATTM', 'evToEbitdaTTM', 'currentEv/EbitdaTTM'));
  add('EV/FCF', first('currentEv/freeCashFlowTTM', 'currentEv/freeCashFlowAnnual'));
  add('P/S', first('psTTM', 'psAnnual'));
  add('PEG', first('pegTTM', 'pegRatio', 'peg'));
  if (v.length) L.push('   Valuation: ' + v.join(' · '));
  const r0 = Array.isArray(rec) && rec[0];
  if (r0) L.push(`   Analysts: ${r0.strongBuy + r0.buy} buy / ${r0.hold} hold / ${r0.sell + r0.strongSell} sell`);
  if (q && q.c) L.push(`   Last close $${q.c.toFixed(2)} (${sg(q.dp)} regular session; after-hours move not included)`);
  L.push('   <i>TTM and balance sheet figures come from the last filing, so they may not include this quarter yet.</i>');
  return L.join('\n');
}
const sg = n => (n >= 0 ? '+' : '') + n.toFixed(1) + '%';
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
  if (MODE === 'keys') { // sends the valuation fields your Finnhub plan provides (for checking what is available)
    const m = (await get('stock/metric', { symbol: 'NVDA', metric: 'all' })).metric || {};
    const ks = Object.keys(m).filter(k => /pe|ev|ebitda|ps|pb|peg|margin|cash|growth/i.test(k)).sort();
    await send('🔧 <b>Fields available (NVDA)</b>\n' + (ks.length ? ks.map(k => `${k}: ${m[k]}`).join('\n') : 'None found, the metrics endpoint returned nothing.'));
    return;
  }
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
