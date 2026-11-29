// Earnings Telegram bot: no dependencies, needs Node 18+
const fs = require('fs');
const KEY = process.env.FINNHUB_KEY, TOKEN = process.env.TG_TOKEN;
let CHAT = process.env.TG_CHAT;
const MODE0 = process.env.MODE || 'morning', DRY = !!process.env.DRY_RUN, FORCE = MODE0 === 'test' || process.env.FORCE === '1';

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

async function main(MODE = MODE0) {
  if (MODE === 'keys') { // sends the valuation fields your Finnhub plan provides (for checking what is available)
    const m = (await get('stock/metric', { symbol: 'NVDA', metric: 'all' })).metric || {};
    const ks = Object.keys(m).filter(k => /pe|ev|ebitda|ps|pb|peg|margin|cash|growth/i.test(k)).sort();
    await send('🔧 <b>Fields available (NVDA)</b>\n' + (ks.length ? ks.map(k => `${k}: ${m[k]}`).join('\n') : 'None found, the metrics endpoint returned nothing.'));
    return;
  }
  if (MODE === 'demo') { // sends real alerts for the latest companies that already reported (does not touch the sent record)
    const cal = (await get('calendar/earnings', { from: et(-14), to: et(0) })).earningsCalendar || [];
    const done = cal.filter(e => WL.has(e.symbol) && e.epsActual != null).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
    if (!done.length) { await send('🧪 Demo: no watchlist company has reported in the last 14 days.'); return; }
    const lines = ['🧪 <b>TEST ALERT (past results, real data)</b>'];
    for (const e of done) lines.push(await resultLine(e));
    await send(lines.join('\n'));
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
}


// ---------- Telegram commands (checked at the start of every run) ----------
const tg = (m, body) => fetch(`https://api.telegram.org/bot${TOKEN}/${m}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined).then(r => r.json());
const CMDS = [['today', 'Results so far + who reports next'], ['week', 'Watchlist reports in the next 7 days'], ['earnings', 'Next date + last result: /earnings DELL'],
  ['demo', 'Sample alert using latest real results'], ['watchlist', 'Show your tickers'], ['add', 'Add a ticker: /add VICR'], ['remove', 'Remove a ticker'], ['status', 'Check the bot is running'], ['help', 'List commands']];
const HELP = '🤖 <b>Earnings bot commands</b>\n' + CMDS.map(c => `/${c[0]} – ${c[1]}`).join('\n') + '\n\n<i>Replies can take up to ~10 minutes: the bot checks Telegram every 5 minutes through GitHub.</i>';
const WLFILE = __dirname + '/watchlist.txt';
const editWL = fn => { const out = fn(fs.readFileSync(WLFILE, 'utf8').split('\n')); if (!DRY) fs.writeFileSync(WLFILE, out.join('\n')); };
const entryLine = e => `• <b>${e.symbol}</b> – ${when(e)} – EPS est ${e.epsEstimate != null ? '$' + e.epsEstimate.toFixed(2) : 'n/a'} · Rev est ${money(e.revenueEstimate)}`;

async function handle(c, a) {
  const T = (a[0] || '').toUpperCase();
  if (c === '/start' || c === '/help') return send(HELP);
  if (c === '/demo') return main('demo');
  if (c === '/today') return main('morning');
  if (c === '/week') {
    const cal = ((await get('calendar/earnings', { from: et(0), to: et(7) })).earningsCalendar || []).filter(e => WL.has(e.symbol))
      .sort((x, y) => x.date.localeCompare(y.date) || x.symbol.localeCompare(y.symbol));
    if (!cal.length) return send('📆 Nothing from your watchlist reports in the next 7 days.');
    const g = {}; cal.forEach(e => (g[e.date] = g[e.date] || []).push(entryLine(e)));
    return send('📆 <b>NEXT 7 DAYS</b>\n' + Object.keys(g).map(d => `\n<b>${d}</b>\n` + g[d].join('\n')).join('\n'));
  }
  if (c === '/earnings') {
    if (!/^[A-Z.\-]{1,6}$/.test(T)) return send('Use it like this: /earnings DELL');
    const cal = (await get('calendar/earnings', { symbol: T, from: et(-120), to: et(120) })).earningsCalendar || [];
    const next = cal.filter(e => e.date >= et(0) && e.epsActual == null).sort((x, y) => x.date.localeCompare(y.date))[0];
    const last = cal.filter(e => e.epsActual != null).sort((x, y) => y.date.localeCompare(x.date))[0];
    const out = [`📌 <b>${T}</b>`];
    out.push(next ? 'Next report:\n' + previewLine(next) : 'No upcoming report date found yet.');
    if (last) out.push('', 'Last reported:', await resultLine(last));
    return send(out.join('\n'));
  }
  if (c === '/watchlist') { const t = [...WL].sort(), rows = []; for (let i = 0; i < t.length; i += 10) rows.push(t.slice(i, i + 10).join(' '));
    return send(`📋 <b>Watchlist (${t.length})</b>\n` + rows.join('\n')); }
  if (c === '/add' || c === '/remove') {
    if (!/^[A-Z.\-]{1,6}$/.test(T)) return send(`Use it like this: ${c} VICR`);
    if (c === '/add') { if (WL.has(T)) return send(`${T} is already on your watchlist.`); editWL(l => [...l, T]); WL.add(T); return send(`✅ Added ${T}. It is saved in watchlist.txt.`); }
    if (!WL.has(T)) return send(`${T} is not on your watchlist.`);
    editWL(l => l.map(x => x.trim().startsWith('#') ? x : x.split(/\s+/).filter(t => t.toUpperCase() !== T).join(' '))); WL.delete(T);
    return send(`🗑 Removed ${T}.`);
  }
  if (c === '/status') return send(`✅ <b>Bot is running</b>\nTime: ${new Date().toLocaleString('en-AU', { timeZone: 'Australia/Melbourne' })} (Melbourne)\nWatchlist: ${WL.size} tickers\nAlerts sent so far: ${readSent().size}\nThis check: ${MODE0}`);
  return send('Unknown command. Send /help for the list.');
}

async function commands() {
  if (!TOKEN) return;
  if (!DRY) await tg('setMyCommands', { commands: CMDS.map(c => ({ command: c[0], description: c[1] })) }).catch(() => {});
  const ups = (await tg('getUpdates')).result || [];
  if (!ups.length) return;
  if (!DRY) await tg(`getUpdates?offset=${Math.max(...ups.map(u => u.update_id)) + 1}&limit=1`); // mark as read so they are not repeated
  for (const u of ups) {
    const m = u.message; if (!m || !m.text || !m.text.startsWith('/')) continue;
    if (CHAT && String(m.chat.id) !== String(CHAT)) continue; // only answer you
    CHAT = CHAT || m.chat.id;
    const [cmd, ...args] = m.text.trim().split(/\s+/);
    try { await handle(cmd.toLowerCase().replace(/@.*/, ''), args); }
    catch (e) { await send('⚠️ That command failed: ' + e.message); }
  }
}

(async () => {
  await commands();
  if (MODE0 !== 'commands') await main();
})().catch(e => { console.error(e); process.exit(1); });
