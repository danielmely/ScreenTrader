// Paper Trading page ("Bot tester"): build a bot out of collapsible boxes, test it on history, save it as its own live paper account.
// Plain script that shares the helpers of index.html ($, esc, store, api, price, cfg).
(() => {
const FILTER_LIST = [['trend', 'Trend (EMA50/EMA200)'], ['super', 'Supertrend agrees'], ['htf', 'Higher timeframe agrees'], ['vwap', 'VWAP side'], ['rsi', 'RSI has room'], ['vol', 'Volume above average'], ['conf', 'Confluence score'], ['rr', 'Reward:risk'], ['session', 'US regular session']];
const TF_NOTE = { '5m': '60 days', '15m': '60 days', '30m': '60 days', '1h': '1 year', '4h': '1 year' };
let meta = { bots: [], presets: [], kinds: {} };
let D = null;            // the draft: what the boxes currently say
let editId = null;       // id of the saved bot being edited, or null for a new one
let view = 'main', viewBot = null, timer = null;
const post = (path, body, method = 'POST') => api(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const usd = (v) => (v < 0 ? '-' : '') + '$' + Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sgn = (v) => (v >= 0 ? '+' : '-') + '$' + Math.abs(v).toFixed(2);
const blank = () => ({ markets: null, tfs: null, kinds: null, startBalance: 10000, days: 30, riskUsd: '', minRR: '', maxContracts: '', maxTrades: '', maxDailyLoss: '', maxOpen: 1, minOne: false, required: [], combos: [], th: { vol: 1.2, conf: 65, rr: 2.5 }, commission: 1, slipTicks: 1, leverage: {}, name: '' });
const allSyms = () => cfg.markets.map((m) => m.symbol);
const sel = (key, all) => new Set(D[key] || all);
const load = () => { D = { ...blank(), ...store.get('testerDraft', {}) }; D.th = { ...blank().th, ...(D.th || {}) }; };
const keep = () => store.set('testerDraft', D);
// draft <-> server config (an empty list on the server means "all")
const toCfg = () => {
  const all = (key, list) => (D[key] && D[key].length && D[key].length < list.length ? D[key] : []);
  const n = (v) => (v === '' || v == null ? null : Number(v));
  return { markets: all('markets', allSyms()), tfs: all('tfs', cfg.timeframes), kinds: all('kinds', Object.keys(meta.kinds)), startBalance: Number(D.startBalance) || 10000, riskUsd: n(D.riskUsd), minRR: n(D.minRR), maxContracts: n(D.maxContracts), maxTrades: n(D.maxTrades), maxDailyLoss: n(D.maxDailyLoss), maxOpen: Number(D.maxOpen) || 1, minOne: !!D.minOne, required: D.required, combos: D.combos || [], th: D.th, commission: Number(D.commission) || 0, slipTicks: Number(D.slipTicks) || 0, leverage: D.leverage };
};
const fromCfg = (c, name) => { D = { ...blank(), ...D, markets: c.markets?.length ? c.markets : null, tfs: c.tfs?.length ? c.tfs : null, kinds: c.kinds?.length ? c.kinds : null, startBalance: c.startBalance ?? 10000, riskUsd: c.riskUsd ?? '', minRR: c.minRR ?? '', maxContracts: c.maxContracts ?? '', maxTrades: c.maxTrades ?? '', maxDailyLoss: c.maxDailyLoss ?? '', maxOpen: c.maxOpen || 1, minOne: !!c.minOne, required: c.required || [], combos: c.combos || [], th: { ...blank().th, ...(c.th || {}) }, commission: c.commission ?? 1, slipTicks: c.slipTicks ?? 1, leverage: c.leverage || {}, name: name || '' }; keep(); };
const openBoxes = () => store.get('tOpen', { mk: true });

const field = (f, label, o = {}) => `<label class="small mut tf">${label}<input type="${o.type || 'number'}" data-f="${f}" ${o.attrs || ''} ${o.ph ? `placeholder="${o.ph}"` : ''}></label>`;
let curInfo = [];
const iTip = (id, text) => { curInfo.push([id, text]); return `<i class="info" data-i="${id}">i</i>`; };
const SUM = {
  mk: () => { const s = sel('markets', allSyms()); return s.size === allSyms().length ? `All ${s.size}` : s.size ? [...s].map((x) => { const m = cfg.markets.find((k) => k.symbol === x); const t = m && /\((.*)\)/.exec(m.name); return t ? t[1] : m ? m.name : x; }).join(', ') : 'None'; },
  tf: () => { const s = sel('tfs', cfg.timeframes); return s.size === cfg.timeframes.length ? 'All' : s.size ? cfg.timeframes.filter((t) => s.has(t)).join(', ') : 'None'; },
  kinds: () => { const n = Object.keys(meta.kinds).length, s = sel('kinds', Object.keys(meta.kinds)); return s.size === n ? 'All' : `${s.size} of ${n}`; },
  bal: () => usd(Number(D.startBalance) || 10000).replace('.00', ''),
  size: () => (D.riskUsd ? `$${D.riskUsd} risk` : 'Default risk') + (D.minRR ? `, ${D.minRR}:1` : ''),
  lev: () => { const n = Object.keys(D.leverage || {}).length; return n ? `${n} capped` : 'No cap'; },
  flt: () => ((D.combos || []).length ? `${D.combos.length} sets` : D.required.length ? `${D.required.length} on` : 'None'),
  cost: () => `$${D.commission} + ${D.slipTicks} tick`,
  data: () => '',
};
const BOXES = [
  ['mk', 'Market', () => `<div class="chips" id="tChMk"></div><div class="small"><a href="#" data-all="markets" style="color:var(--acc)">all/none</a></div>`],
  ['tf', 'Timeframes', () => `<div class="chips" id="tChTf"></div><div class="small"><a href="#" data-all="tfs" style="color:var(--acc)">all/none</a></div><div class="small mut" style="margin-top:6px">History: 5m, 15m, 30m about 60 days; 1h, 4h about a year.</div>`],
  ['kinds', 'Setups', () => `<div class="chips" id="tChKinds"></div><div class="small"><a href="#" data-all="kinds" style="color:var(--acc)">all/none</a></div>`],
  ['bal', 'Starting balance', () => `<div class="actions">${field('startBalance', 'Account $', { attrs: 'min="100" step="100" style="width:110px"' })}</div>`],
  ['size', 'Trade size and limits', () => `<div class="actions">${field('riskUsd', 'Risk $ per trade', { attrs: 'min="1" style="width:90px"', ph: 'default' })}${iTip('iRisk', 'Leave empty to use the Risk per trade from Trade Settings. Contracts are sized so the stop loses about this much, capped by Max contracts.')}</div>
    <div class="actions">${field('minRR', 'Min reward:risk', { attrs: 'min="1" max="10" step="0.1" style="width:70px"', ph: 'default' })}${iTip('iRR', 'Only signals whose reward is at least this many times the risk. Never lower than the minimum in Trade Settings, because that one decides which setups are detected at all.')}</div>
    <div class="actions">${field('maxContracts', 'Max contracts', { attrs: 'min="1" style="width:70px"', ph: 'default' })}${field('maxOpen', 'Max open trades', { attrs: 'min="1" max="10" style="width:60px"' })}</div>
    <div class="actions">${field('maxTrades', 'Trades per day', { attrs: 'min="1" style="width:70px"', ph: 'default' })}${field('maxDailyLoss', 'Daily loss limit $', { attrs: 'min="1" style="width:80px"', ph: 'default' })}${iTip('iLim', 'Empty boxes use the limits from the Auto-Trade panel.')}</div>
    <div class="actions"><label class="small"><input type="checkbox" data-f="minOne"> Trade at least 1 contract</label>${iTip('iMin', 'Futures contracts have a fixed size, so one contract can risk more than your risk per trade. When on, those signals are taken with 1 contract and the real risk can exceed your setting. When off, they are skipped.')}</div>`],
  ['lev', 'Leverage', () => `<div class="small mut">Max leverage per market, 0 = no cap.${iTip('iLev', 'Leverage is the position value (price x contract value x contracts) divided by the account balance. Contracts are cut to fit the cap, and a signal is skipped if even one contract is over it.')}</div><div id="tLev"></div>`],
  ['flt', 'Filters and thresholds', () => `<div class="small mut">A signal is only taken when every ticked filter is true.${iTip('iFlt', 'Skipped signals are listed with the reason. The button tries every possible combination of the ticked filters (any number of them, not all at once) with different volume, confluence and reward:risk values, and ranks them by their worse half.')}</div>
    <div id="tCombo" class="small" style="margin:6px 0"></div><div id="tReq" style="margin-top:6px"></div>
    <div class="actions"><label class="small mut">Volume x <input type="number" data-th="vol" min="0" max="10" step="0.1" style="width:60px"></label><label class="small mut">Confluence <input type="number" data-th="conf" min="0" max="100" step="5" style="width:60px"></label><label class="small mut">R:R <input type="number" data-th="rr" min="1" max="10" step="0.5" style="width:60px"></label></div>
    <div class="actions"><button class="sm" id="tThTest">Test every combination of ticked filters</button></div><div id="tThOut" class="small" style="margin-top:8px"></div>`],
  ['cost', 'Costs', () => `<div class="actions">${field('commission', 'Fee $ per contract (round trip)', { attrs: 'min="0" max="50" step="0.05" style="width:70px"' })}${field('slipTicks', 'Slippage ticks per entry', { attrs: 'min="0" max="20" step="1" style="width:60px"' })}</div>`],
  ['data', 'Data coverage', () => `<div id="tCov" class="small mut">Run a test to see how far back each market and timeframe goes.</div>`],
  ['sf', 'Strategy finder', () => `<div class="small mut">Tests every setup on every timeframe.${iTip('iSf', 'Covers up to a year (5m, 15m and 30m data only goes back about 60 days), net of your fees and slippage, in R. Each group is scored on an earlier period and on a later period it was not picked from, plus how many separate quarters made money. Robust means positive in both periods and in most quarters.')}</div><div class="actions"><button class="sm" id="tSfRun">Find best strategies</button></div><div id="tSfOut" class="small" style="margin-top:10px"></div>`],
  ['ff', 'Filter finder', () => `<div class="small mut">Tests all 512 filter sets.${iTip('iFf', 'Checks 9 filters on every signal, then tests every combination with several volume, confluence and reward:risk values. A combination is scored by its worse half, an earlier and a later period. A shuffle test shows how often luck alone would score this well.')}</div><div class="actions"><button class="sm" id="tFfRun">Find best filters</button></div><div id="tFfOut" class="small" style="margin-top:10px"></div>`],
];

// ---- drawing ----
const root = () => $('tester');
const boxHtml = () => { const o = openBoxes(); return BOXES.map(([k, t, body]) => { curInfo = []; const b = body(); return `<details class="dd tcol" data-k="${k}"${o[k] ? ' open' : ''}><summary><span>${t}<span class="cnt" id="tv_${k}"></span></span></summary><div class="body">${b}${curInfo.map(([id, tx]) => `<div class="infotext" id="${id}" hidden>${tx}</div>`).join('')}</div></details>`; }).join(''); };
const chips = (id, items, key) => { const s = sel(key, items.map((i) => i[0])); $(id).innerHTML = items.map(([v, n]) => `<span class="chip ${s.has(v) ? 'on' : ''}" data-ch="${key}" data-v="${esc(v)}">${esc(n)}</span>`).join(''); };
function syncUI() {
  chips('tChMk', cfg.markets.map((m) => [m.symbol, m.name]), 'markets'); chips('tChTf', cfg.timeframes.map((t) => [t, t]), 'tfs'); chips('tChKinds', Object.entries(meta.kinds), 'kinds');
  root().querySelectorAll('[data-f]').forEach((el) => { if (document.activeElement === el) return; if (el.type === 'checkbox') el.checked = !!D[el.dataset.f]; else el.value = D[el.dataset.f] ?? ''; });
  root().querySelectorAll('[data-th]').forEach((el) => { if (document.activeElement !== el) el.value = D.th[el.dataset.th]; });
  root().querySelectorAll('.reqCb').forEach((el) => { el.checked = D.required.includes(el.value); });
  $('tLev').innerHTML = cfg.markets.map((m) => `<div class="actions" style="margin:6px 0"><label class="small mut" style="display:flex;justify-content:space-between;width:100%;align-items:center">${esc(m.name)} <span>max <input type="number" data-lev="${esc(m.symbol)}" min="0" max="1000" step="1" value="${D.leverage[m.symbol] || 0}" style="width:64px"> x</span></label></div>`).join('');
  { const cb = D.combos || []; $('tCombo').innerHTML = cb.length ? `<b>${cb.length} filter sets</b>: a signal is taken when it fits any one of them. <a href="#" id="tComboClear">clear</a><div class="mut">${cb.map((c) => esc(c.keys.map((k) => (k === 'vol' ? 'vol ' + c.th.vol + 'x' : k === 'conf' ? 'conf ' + c.th.conf : k === 'rr' ? 'R:R ' + c.th.rr : k)).join(' + '))).join('<br>')}</div>` : ''; }
  for (const k of Object.keys(SUM)) { const e = $('tv_' + k); if (e) e.textContent = SUM[k](); }
  $('tName').value = D.name || ''; $('tDays').value = String(D.days);
  $('tSave').textContent = editId ? 'Update bot' : 'Save bot'; $('tSaveNew').hidden = !editId;
  $('tEditNote').textContent = editId ? 'Editing a saved bot. Update bot replaces its rules and keeps its trades.' : '';
}

// ---- saved bots ----
const botSummary = (c) => { const mk = c.markets.length ? c.markets.map((x) => { const m = cfg.markets.find((k) => k.symbol === x); const t = m && /\((.*)\)/.exec(m.name); return t ? t[1] : m ? m.name : x; }).join(', ') : 'All markets'; return `${mk} · ${c.tfs.length ? c.tfs.join(', ') : 'all timeframes'}${(c.combos || []).length ? ' · ' + c.combos.length + ' filter sets' : c.required.length ? ' · ' + c.required.join(' + ') : ''}`; };
function drawBots() {
  const el = $('tBots'); if (!el) return;
  el.innerHTML = meta.bots.length ? meta.bots.map((b) => { const s = b.stats; return `<div class="botc" data-id="${b.id}"><div class="row"><b>${esc(b.name)}</b><label class="small"><input type="checkbox" class="botOn" data-id="${b.id}" ${s.config.enabled ? 'checked' : ''}> On</label></div>
    <div class="small mut">${esc(botSummary(s.config))}</div>
    <div class="row" style="margin-top:6px"><span><b>${usd(s.balance)}</b> <span class="${s.net >= 0 ? 'win' : 'loss'}">${sgn(s.net)}</span></span><span class="small mut">${s.closed} closed${s.open ? ', ' + s.open + ' open' : ''} · ${s.winRate == null ? 'no wins yet' : (s.winRate * 100).toFixed(0) + '% wins'}</span></div>
    <div class="actions"><button class="sm botOpen" data-id="${b.id}">Open</button>${b.legacy ? '' : `<button class="sm botEdit" data-id="${b.id}">Edit in tester</button>`}</div></div>`; }).join('') : '<div class="small mut">No saved bots yet. Set up the boxes above, press Run test, then Save bot.</div>';
  $('tBotsCnt').textContent = meta.bots.length ? meta.bots.length + ' saved' : '';
}
async function loadBots() { try { const r = await api('/api/bots'); meta.bots = r.bots; meta.presets = r.presets; if (!Object.keys(meta.kinds).length) { meta.kinds = r.kinds; syncUI(); } drawPresets(); drawBots(); } catch (e) { const m = $('tBots'); if (m) m.textContent = e.message; } }
function drawPresets() {
  $('tPresetList').innerHTML = meta.presets.map((p, i) => `<div class="botc"><div class="row"><b>${esc(p.name)}</b><i class="info" data-i="iP${i}">i</i></div><div class="infotext" id="iP${i}" hidden>${esc(p.note)}</div>
    <div class="small mut">${esc(botSummary({ markets: p.cfg.markets || [], tfs: p.cfg.tfs || [], required: p.cfg.required || [], combos: p.cfg.combos || [] }))}</div><div class="actions"><button class="sm preLoad" data-i="${i}">Load into tester</button></div></div>`).join('');
}
function drawBot(r) {
  const c = r.config, m = (v) => sgn(v);
  $('tBotHead').innerHTML = `<div class="row"><b style="font-size:18px">${esc(c.name || 'Bot')}</b><label class="small"><input type="checkbox" id="tBotOn" ${c.enabled ? 'checked' : ''}> On</label></div><div class="small mut">${esc(botSummary(c))}</div>
    <div style="font-size:28px;font-weight:700;margin-top:8px">${usd(r.balance)}</div><div class="small ${r.net >= 0 ? 'win' : 'loss'}">${r.net >= 0 ? '+' : ''}${r.startBalance ? ((r.balance - r.startBalance) / r.startBalance * 100).toFixed(2) : '0.00'}% since start · ${r.skipped} signals skipped</div>
    <div class="small" style="margin:10px 0">${r.closed || r.open ? `Net <b class="${r.net >= 0 ? 'win' : 'loss'}">${m(r.net)}</b> · Today <b class="${r.today >= 0 ? 'win' : 'loss'}">${m(r.today)}</b><br><span class="mut">${r.closed} closed${r.open ? `, ${r.open} open` : ''} · win rate ${r.winRate == null ? 'n/a' : (r.winRate * 100).toFixed(0) + '%'} · avg ${r.avgR == null ? 'n/a' : r.avgR + 'R'} · profit factor ${r.profitFactor ?? 'n/a'} · max drawdown $${r.maxDrawdown.toFixed(2)}</span>` : 'No trades yet. They appear when a fresh confirmed signal prints.'}</div>`;
  $('tBotList').innerHTML = r.trades.map((x) => `<div class="list-item" style="cursor:default"><div><b>${esc(x.name)}</b> ${esc(x.tf)} <span class="badge ${x.dir}">${x.dir}</span><br><span class="mut">${esc(x.label)}${x.status === 'skipped' ? ' · skipped: ' + esc(x.why) : ` · ${x.qty}x at ${price(x.fill)}${x.via ? ' · via ' + esc(x.via) : ''}`}</span></div><div style="text-align:right"><b class="${x.status === 'win' ? 'win' : x.status === 'loss' ? 'loss' : ''}">${x.status === 'open' ? 'open' : x.status === 'skipped' ? '-' : m(x.pnl)}</b><br><span class="mut">${x.status === 'timeout' ? 'timed out' : ''}</span></div></div>`).join('');
  $('tBotEdit').hidden = viewBot === 'main';
}
async function loadBot() { if (!viewBot) return; try { drawBot(await api('/api/bots/' + viewBot)); } catch (e) { $('tBotHead').textContent = e.message; } }

// ---- views ----
function setView(v) {
  view = v; ['Main', 'Pre', 'Bot'].forEach((k) => { $('tv' + k).hidden = k.toLowerCase() !== v; });
  $('tTitle').textContent = v === 'pre' ? 'Preset bots' : v === 'bot' ? 'Bot' : 'Paper Trading';
  $('tester').scrollTo(0, 0); clearInterval(timer); timer = null;
  if (v === 'bot') { loadBot(); timer = setInterval(loadBot, 30000); } else if (v === 'main') { loadBots(); timer = setInterval(loadBots, 30000); }
}
function openTester() {
  if (!D) { load(); $('tBoxes').innerHTML = boxHtml(); $('tReq').innerHTML = FILTER_LIST.map(([k, n]) => `<label class="small" style="display:block;margin:4px 0"><input type="checkbox" class="reqCb" value="${k}"> ${n}</label>`).join(''); }
  $('tester').hidden = false; document.body.style.overflow = 'hidden'; $('closeMenu').click(); syncUI(); setView('main'); loadPaper();
}
function closeTester() { $('tester').hidden = true; document.body.style.overflow = ''; clearInterval(timer); timer = null; }

// ---- running a test ----
async function run() {
  const b = $('tRun'); b.disabled = true; $('tRes').textContent = 'Running the test. This can take up to a minute...';
  try { const r = await post('/api/backtest', { days: D.days, config: toCfg() }); $('tRes').innerHTML = btHtml(r); drawCov(r.coverage); $('tResSum').textContent = r.trades ? `${sgn(r.net)} · ${r.trades} trades` : 'no trades'; }
  catch (e) { $('tRes').textContent = e.message; }
  b.disabled = false;
}
function drawCov(cov) {
  const rows = (cov || []).map((c) => c.error ? `${esc(c.symbol)} ${c.tf}: ${esc(c.error)}` : `${esc((cfg.markets.find((m) => m.symbol === c.symbol) || {}).name || c.symbol)} ${c.tf}: ${new Date(c.from).toLocaleDateString()} to ${new Date(c.to).toLocaleDateString()} (${c.bars} candles)`);
  $('tCov').innerHTML = rows.length ? rows.join('<br>') : 'No data loaded.';
}

// ---- saving ----
async function save(asNew) {
  const msg = $('tSaveMsg'); D.name = $('tName').value.trim(); keep(); msg.textContent = 'Saving...';
  try {
    if (editId && !asNew) { await post('/api/bots/' + editId + '/config', { ...toCfg(), name: D.name || undefined }); msg.textContent = 'Bot updated.'; }
    else { const r = await post('/api/bots', { name: D.name, config: toCfg() }); editId = r.id; msg.textContent = 'Saved. It is now running as its own paper account on live data.'; }
    await loadBots(); syncUI();
  } catch (e) { msg.textContent = e.message; }
}

// ---- finders (same output as before; the buttons now apply to the boxes above) ----
  const sfDraw = (r) => {
    const f = (v) => (v == null ? 'n/a' : (v >= 0 ? '+' : '') + v + 'R');
    const row = (g) => `<div class="list-item" style="cursor:default"><div><b>${esc(g.key)}</b><br><span class="mut">${g.all.n} trades · win ${g.all.win}% · quarters up ${g.quartersPositive}/${g.quartersTested}</span></div><div style="text-align:right">Later period <b class="${g.outOfSample.exp > 0 ? 'win' : 'loss'}">${f(g.outOfSample.exp)}</b><br><span class="mut">earlier ${f(g.inSample.exp)}</span></div></div>`;
    if (!r.tested) { $('tSfOut').innerHTML = esc(r.note || 'No signals found.'); return; }
    const b = r.baseline;
    $('tSfOut').innerHTML = `<div class="mut">${r.tested} signals over ${r.days} days across ${r.combos} setup/timeframe groups. Average per trade after costs: <b class="${b.exp > 0 ? 'win' : 'loss'}">${f(b.exp)}</b>, win rate ${b.win}%.</div>`
      + `<h2 style="margin-top:12px">${r.robust.length ? 'Robust strategies' : 'No robust strategy found'}</h2>` + (r.robust.length ? r.robust.map(row).join('') : '<div class="mut">Nothing was profitable in both periods and in most quarters after costs.</div>')
      + `<h2 style="margin-top:12px">Best by later period</h2>` + r.top.slice(0, 6).map(row).join('')
      + `<h2 style="margin-top:12px">Worst</h2>` + r.worst.slice(0, 3).map(row).join('')
      + `<div class="mut" style="margin-top:8px">Fee $${r.assumptions.fee}, ${r.assumptions.slipTicks} tick slippage, min ${r.assumptions.minRR}:1. R is measured on one contract's own risk, so results do not depend on your risk setting.</div>`;
  };
  const ffDraw = (r, out = $('tFfOut')) => {
    const f = (v) => (v == null ? 'n/a' : (v >= 0 ? '+' : '') + v + 'R');
    out.innerHTML = r.universes.map((u) => {
      if (!u.results || !u.results.length) return `<h2 style="margin-top:10px">${esc(u.name)}</h2><div class="mut">Not enough signals (${u.signals}) to test filters.</div>`;
      const verdict = u.luckChance <= 10 ? '<b class="win">Unlikely to be luck</b>' : u.luckChance <= 30 ? '<b style="color:var(--warn)">Possibly luck</b>' : '<b class="loss">Probably luck</b>';
      window.ffRes = window.ffRes || {}; window.ffRes[u.name] = u.results; window.ffCons = window.ffCons || {}; window.ffCons[u.name] = u.consensus;
      return `<h2 style="margin-top:12px">${esc(u.name)}</h2><div class="mut">${u.signals} signals, ${u.combosTested} combinations, no filters: ${f(u.baseline.exp)} per trade, ${u.baseline.win}% wins. Chance a result this good is luck: ${u.luckChance}% ${verdict}</div>` + `${u.consensus ? `<div class="list-item" style="cursor:default;border:1px solid var(--acc);border-radius:10px;margin:8px 0;padding:10px"><div><b>Combined strategy</b><br>${u.consensus.keys.map((k) => k === 'vol' ? 'vol ' + u.consensus.th.vol + 'x' : k === 'conf' ? 'conf ' + u.consensus.th.conf : k === 'rr' ? 'R:R ' + u.consensus.th.rr : k).join(' + ')}<br><span class="mut">${u.consensus.n} trades · win ${u.consensus.win}% · ${u.consensus.tfs.join(', ')}</span></div><div style="text-align:right"><b class="${u.consensus.exp > 0 ? 'win' : 'loss'}">${f(u.consensus.exp)}</b><br><span class="mut">earlier ${f(u.consensus.earlier)} · later ${f(u.consensus.later)}</span><br><button class="sm useC" data-u="${esc(u.name)}">Use in paper trading</button></div></div>` : ''}`
        + u.results.map((g) => `<div class="list-item" style="cursor:default"><div><b>${esc(g.filters)}</b><br><span class="mut">${g.n} trades · win ${g.win}%</span></div><div style="text-align:right"><b class="${g.exp > 0 ? 'win' : 'loss'}">${f(g.exp)}</b><br><span class="mut">earlier ${f(g.earlier)} · later ${f(g.later)}</span><br><a href="#" class="useF" data-u="${esc(u.name)}" data-k="${u.results.indexOf(g)}">use these filters</a></div></div>`).join('');
    }).join('') + `<div class="mut" style="margin-top:8px">Filters: ${r.filters.map((x) => esc(x.key) + ' = ' + esc(x.desc)).join('; ')}.</div>`;
  };
  const btHtml = (r) => {
    const m = (v) => (v >= 0 ? '+' : '-') + '$' + Math.abs(v).toFixed(2), pct = (v) => (v == null ? 'n/a' : (v * 100).toFixed(0) + '%');
    const a = r.assumptions, cov = r.coverage.filter((c) => c.from);
    const spark = r.curve.length > 1 ? (() => { const lo = Math.min(0, ...r.curve), hi = Math.max(0, ...r.curve), W = 300, H = 60, y = (v) => H - ((v - lo) / ((hi - lo) || 1)) * H; return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:60px;background:#0f151c;border-radius:8px"><line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="#2a3441" stroke-dasharray="3"/><polyline fill="none" stroke="${r.net >= 0 ? '#3ddc84' : '#ff6b6b'}" stroke-width="2" points="${r.curve.map((v, i) => `${(i / (r.curve.length - 1) * W).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}"/></svg>`; })() : '';
    const grp = (t, g) => g.length ? `<div style="margin-top:8px"><b>${t}</b><br>${g.map((x) => `<span class="mut">${esc(x.key)}</span> ${x.n} trades, ${pct(x.winRate)} wins, <b class="${x.net >= 0 ? 'win' : 'loss'}">${m(x.net)}</b>`).join('<br>')}</div>` : '';
    return r.trades ? `Net <b class="${r.net >= 0 ? 'win' : 'loss'}">${m(r.net)}</b> over ${r.days} days<br><span class="mut">Without fees and slippage: <b class="${r.noCosts.net >= 0 ? 'win' : 'loss'}">${m(r.noCosts.net)}</b> (costs took ${m(Math.round((r.noCosts.net - r.net) * 100) / 100).replace('+', '')})</span><br><span class="mut">${r.stats && r.stats.avgWinR != null && r.stats.avgLossR != null ? `Avg win ${r.stats.avgWinR}R (${m(r.stats.avgWin)}), avg loss ${r.stats.avgLossR}R (${m(r.stats.avgLoss)}). You need a ${(r.stats.breakEvenWinRate * 100).toFixed(0)}% win rate to break even; you got ${pct(r.winRate)}.<br>` : ''}${r.trades} trades from ${r.signals} signals · win rate ${pct(r.winRate)} · avg ${r.avgR}R · profit factor ${r.profitFactor ?? 'n/a'} · max drawdown $${r.maxDrawdown.toFixed(2)} · best day ${m(r.bestDay)} · worst day ${m(r.worstDay)}</span>${spark}`
      + grp('By market', r.byMarket) + grp('By timeframe', r.byTimeframe) + grp('By setup', r.bySetup)
      + `<div style="margin-top:8px" class="mut"><b>Not taken:</b> ${Object.entries(r.skipped).map(([k, v]) => `${v} (${esc(k)})`).join(', ') || 'none'}</div>`
      + `<div style="margin-top:8px" class="mut">Assumptions: $${a.riskUsd} risk, min ${a.minRR}:1, ${a.maxContracts} contract max, ${a.maxOpen} open at once, ${a.maxTradesPerDay} trades/day, $${a.maxDailyLoss} daily loss, $${a.fee} fee, ${a.slipTicks} tick slippage. Data covers ${cov.length ? new Date(Math.min(...cov.map((c) => c.from))).toLocaleDateString() + ' to ' + new Date(Math.max(...cov.map((c) => c.to))).toLocaleDateString() : 'nothing'}. If a candle touches stop and target, the stop counts first. This replay does not hide setups the live scanner hides, free data may be delayed or thin, and past results do not predict future results.</div>`
      + `<div style="margin-top:8px"><b>Latest trades</b></div>` + r.recent.slice(0, 15).map((x) => `<div class="list-item" style="cursor:default"><div><b>${esc(x.name)}</b> ${esc(x.tf)} <span class="badge ${x.dir}">${x.dir}</span><br><span class="mut">${esc(x.label)} · ${new Date(x.t).toLocaleString()}</span></div><div style="text-align:right"><b class="${x.pnl >= 0 ? 'win' : 'loss'}">${m(x.pnl)}</b><br><span class="mut">${x.qty}x ${x.status}</span></div></div>`).join('')
      : `No trades qualified in this period (${r.signals} signals found${Object.keys(r.skipped).length ? '; not taken: ' + Object.entries(r.skipped).map(([k, v]) => `${v} ${esc(k)}`).join(', ') : ''}). Try more days, more timeframes, or a lower minimum reward:risk.`;
  };

// ---- events ----
const apply = (keys, th, tfs, el, text) => { D.combos = []; D.required = keys; D.th = { ...D.th, ...th }; if (tfs && tfs.length) D.tfs = tfs; keep(); syncUI(); if (el) { el.textContent = text; if ('disabled' in el) el.disabled = true; } };
function wire() {
  const R = root();
  $('tBack').onclick = () => (view === 'main' ? closeTester() : setView('main'));
  $('tRun').onclick = run;
  $('tDays').onchange = (e) => { D.days = Number(e.target.value); keep(); };
  R.addEventListener('toggle', (e) => { const d = e.target; if (d.matches && d.matches('details.tcol')) { const o = openBoxes(); o[d.dataset.k] = d.open; store.set('tOpen', o); } }, true);
  R.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.f) { D[t.dataset.f] = t.type === 'checkbox' ? t.checked : t.value; }
    else if (t.dataset.th) { D.th[t.dataset.th] = Number(t.value); }
    else if (t.dataset.lev !== undefined) { const v = Math.min(1000, Math.max(0, Number(t.value) || 0)); if (v) D.leverage[t.dataset.lev] = v; else delete D.leverage[t.dataset.lev]; }
    else if (t.classList.contains('reqCb')) { D.required = [...R.querySelectorAll('.reqCb:checked')].map((x) => x.value); }
    else if (t.classList.contains('botOn')) { post('/api/bots/' + t.dataset.id + '/config', { enabled: t.checked }).then(loadBots).catch(() => {}); return; }
    else if (t.id === 'tBotOn') { post('/api/bots/' + viewBot + '/config', { enabled: t.checked }).then(drawBot).catch(() => {}); return; }
    else return;
    keep(); syncUI();
  });
  R.addEventListener('click', async (e) => {
    const t = e.target; const ch = t.closest && t.closest('.chip[data-ch]');
    if (ch) { const key = ch.dataset.ch, all = key === 'markets' ? allSyms() : key === 'tfs' ? cfg.timeframes : Object.keys(meta.kinds); const s = sel(key, all); s.has(ch.dataset.v) ? s.delete(ch.dataset.v) : s.add(ch.dataset.v); D[key] = [...s]; keep(); syncUI(); return; }
    const al = t.closest && t.closest('a[data-all]');
    if (al) { e.preventDefault(); const key = al.dataset.all, all = key === 'markets' ? allSyms() : key === 'tfs' ? cfg.timeframes : Object.keys(meta.kinds); D[key] = sel(key, all).size === all.length ? [] : null; keep(); syncUI(); return; }
    if (t.id === 'tComboClear') { e.preventDefault(); D.combos = []; keep(); syncUI(); return; }
    const useC = t.closest && t.closest('.useC'); if (useC) { const c = (window.ffCons || {})[useC.dataset.u]; if (c) apply(c.keys, c.th, c.tfs, useC, 'Loaded into the boxes above'); return; }
    const useF = t.closest && t.closest('.useF'); if (useF) { e.preventDefault(); const g = ((window.ffRes || {})[useF.dataset.u] || [])[Number(useF.dataset.k)]; if (g) apply(g.keys, g.th, null, useF, 'loaded into the boxes above'); return; }
    const pl = t.closest && t.closest('.preLoad'); if (pl) { const p = meta.presets[Number(pl.dataset.i)]; if (p) { editId = null; fromCfg(p.cfg, p.name); syncUI(); setView('main'); $('tRes').textContent = 'Preset loaded. Press Run test to see how it did on history, or Save bot to start paper trading it.'; } return; }
    const op = t.closest && t.closest('.botOpen'); if (op) { viewBot = op.dataset.id; $('tBotHead').textContent = 'Loading...'; $('tBotList').innerHTML = ''; setView('bot'); return; }
    const ed = t.closest && t.closest('.botEdit'); if (ed) { const b = meta.bots.find((x) => x.id === ed.dataset.id); if (b) { editId = b.id; fromCfg(b.stats.config, b.name); syncUI(); setView('main'); } return; }
  });
  $('tBotEdit').onclick = () => { const b = meta.bots.find((x) => x.id === viewBot); if (b) { editId = b.id; fromCfg(b.stats.config, b.name); syncUI(); setView('main'); } };
  $('tBotReset').onclick = async () => { if (!confirm('Erase this bot\'s results?')) return; try { drawBot(await post('/api/bots/' + viewBot + '/reset')); } catch {} };
  $('tBotDel').onclick = async () => { if (!confirm('Delete this bot and its results?')) return; try { await post('/api/bots/' + viewBot, {}, 'DELETE'); if (editId === viewBot) editId = null; setView('main'); syncUI(); } catch {} };
  $('tSave').onclick = () => save(false); $('tSaveNew').onclick = () => save(true);
  $('tNew').onclick = () => { editId = null; D = { ...blank() }; keep(); syncUI(); $('tRes').textContent = 'Cleared. Pick your settings and press Run test.'; };
  $('tPresets').onclick = () => setView('pre');
  $('tSfRun').onclick = async () => { const b = $('tSfRun'); b.disabled = true; $('tSfOut').textContent = 'Testing every setup. This can take a minute...'; try { sfDraw(await post('/api/strategyfinder', { days: 365 })); } catch (e) { $('tSfOut').textContent = e.message; } b.disabled = false; };
  $('tFfRun').onclick = async () => { const b = $('tFfRun'); b.disabled = true; $('tFfOut').textContent = 'Testing every filter combination. This can take a minute...'; try { ffDraw(await post('/api/filterfinder')); } catch (e) { $('tFfOut').textContent = e.message; } b.disabled = false; };
  $('tThTest').onclick = async () => { const b = $('tThTest'), pool = [...R.querySelectorAll('.reqCb:checked')].map((x) => x.value); b.disabled = true; $('tThOut').textContent = 'Testing every combination of the ticked filters' + (pool.length ? ' (' + pool.length + ')' : ' (none ticked, so all 9)') + '...'; try { ffDraw(await post('/api/filterfinder', { pool }), $('tThOut')); } catch (e) { $('tThOut').textContent = e.message; } b.disabled = false; };
}
window.openTester = () => { openTester(); if (!root().dataset.wired) { root().dataset.wired = '1'; wire(); } };
})();
