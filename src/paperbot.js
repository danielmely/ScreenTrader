// Paper trading bot: follows the same rules as the live auto-trader and takes every confirmed signal that passes them,
// then resolves each trade against real candles to show what the profit and loss would look like. No real orders are ever sent.
import { getCandles } from './providers.js';
import { CONTRACTS } from './broker.js';
import { brokerConfig } from './autotrade.js';
import { load, save } from './store.js';
import { liveRaw, failed, cleanKeys, cleanTh, DEFAULT_TH } from './filters.js';
import { SETUP_LABELS } from './setups.js';
import { MARKETS } from './markets.js';

const MAX_HOURS = 12; // a trade still open after this long is closed at the latest price
const today = (ms = Date.now()) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const TFS = ['5m', '15m', '30m', '1h', '4h'];
const SYMS = new Set(MARKETS.map((m) => m.symbol));
const KINDS = new Set(Object.keys(SETUP_LABELS));
const num = (v, lo, hi) => { if (v === null || v === '' || v === undefined) return undefined; v = Number(v); return Number.isFinite(v) && v >= lo && v <= hi ? v : undefined; };

// Leverage cap: position value (price x point value x contracts) may not exceed leverage x account balance. 0 or unset = no cap.
export function leverageMax(lev, balance, price, pointValue) { return lev > 0 ? Math.floor(lev * Math.max(0, balance) / (price * pointValue)) : Infinity; }

export const comboName = (c) => c.keys.map((k) => (k === 'vol' ? 'vol ' + c.th.vol + 'x' : k === 'conf' ? 'conf ' + c.th.conf : k === 'rr' ? 'R:R ' + c.th.rr : k)).join(' + ');

// One paper account. Every saved bot is its own account with its own file, rules and results.
export function createPaperBot(file, initial = {}, mem = false) {
  const st = (mem ? null : load(file, null)) || { enabled: true, name: '', markets: [], kinds: [], riskUsd: null, minRR: null, maxTrades: null, maxDailyLoss: null, maxContracts: null, commission: 1.0, slipTicks: 1, startBalance: 10000, minOne: false, maxOpen: 1, required: [], combos: [], tfs: [], th: DEFAULT_TH, leverage: {}, trades: [], ...initial };
  const persist = () => { if (!mem) save(file, st); };
  const config = () => ({ enabled: st.enabled, name: st.name || '', markets: st.markets || [], kinds: st.kinds || [], riskUsd: st.riskUsd ?? null, minRR: st.minRR ?? null, maxTrades: st.maxTrades ?? null, maxDailyLoss: st.maxDailyLoss ?? null, maxContracts: st.maxContracts ?? null, commission: st.commission, slipTicks: st.slipTicks, startBalance: st.startBalance ?? 10000, minOne: st.minOne === true, maxOpen: st.maxOpen || 1, required: st.required || [], combos: st.combos || [], tfs: st.tfs || [], th: st.th || DEFAULT_TH, leverage: st.leverage || {} });
  function setConfig(b = {}) {
    if ('enabled' in b) st.enabled = !!b.enabled;
    if (typeof b.name === 'string') st.name = b.name.trim().slice(0, 40);
    { const c = num(b.commission, 0, 50); if (c !== undefined) st.commission = c; }
    { const k = num(b.slipTicks, 0, 20); if (k !== undefined) st.slipTicks = Math.round(k); }
    if (b.leverage && typeof b.leverage === 'object') { const lv = {}; for (const [k, v] of Object.entries(b.leverage)) { const n = Number(v); if (SYMS.has(k) && Number.isFinite(n) && n > 0 && n <= 1000) lv[k] = Math.round(n * 10) / 10; } st.leverage = lv; }
    { const mo = num(b.maxOpen, 1, 10); if (mo !== undefined) st.maxOpen = Math.round(mo); }
    if ('required' in b) st.required = cleanKeys(b.required);
    if (b.th) st.th = cleanTh(b.th);
    if ('combos' in b) st.combos = Array.isArray(b.combos) ? b.combos.slice(0, 20).map((c) => ({ keys: cleanKeys(c?.keys), th: cleanTh(c?.th) })).filter((c) => c.keys.length) : [];
    if ('tfs' in b) st.tfs = Array.isArray(b.tfs) ? b.tfs.filter((x) => TFS.includes(x)) : [];
    if ('markets' in b) st.markets = Array.isArray(b.markets) ? b.markets.filter((x) => SYMS.has(x)) : [];
    if ('kinds' in b) st.kinds = Array.isArray(b.kinds) ? b.kinds.filter((x) => KINDS.has(x)) : [];
    for (const [k, lo, hi, round] of [['riskUsd', 1, 1e6, false], ['minRR', 1, 10, false], ['maxTrades', 1, 50, true], ['maxDailyLoss', 1, 1e6, false], ['maxContracts', 1, 50, true]]) {
      if (k in b) { if (b[k] === null || b[k] === '') st[k] = null; else { const v = num(b[k], lo, hi); if (v !== undefined) st[k] = round ? Math.round(v) : v; } }
    }
    if ('minOne' in b) st.minOne = !!b.minOne;
    { const sb = num(b.startBalance, 100, 1e7); if (sb !== undefined) st.startBalance = Math.round(sb); }
    persist();
  }
  const wipe = () => { for (const k of Object.keys(st)) delete st[k]; Object.assign(st, { enabled: true, name: '', markets: [], kinds: [], riskUsd: null, minRR: null, maxTrades: null, maxDailyLoss: null, maxContracts: null, commission: 1.0, slipTicks: 1, startBalance: 10000, minOne: false, maxOpen: 1, required: [], combos: [], tfs: [], th: DEFAULT_TH, leverage: {}, trades: [] }); persist(); };
  const reset = () => { st.trades = []; persist(); };
  const money = (t, exit) => { const spec = CONTRACTS[t.symbol]; return ((t.dir === 'long' ? exit - t.fill : t.fill - exit) * spec.pointValue * t.qty) - st.commission * t.qty; };

  async function resolve() {
    let changed = false;
    for (const t of st.trades) {
      if (t.status !== 'open') continue;
      let c; try { c = await getCandles(t.symbol, t.tf); } catch { continue; }
      const bars = c.filter((b) => b.t >= t.openedAt);
      let done = false;
      for (const b of bars) {
        const hitStop = t.dir === 'long' ? b.l <= t.stop : b.h >= t.stop;
        const hitTgt = t.dir === 'long' ? b.h >= t.target : b.l <= t.target;
        if (hitStop || hitTgt) { // both in one candle: assume the stop came first (the pessimistic reading)
          t.status = hitStop ? 'loss' : 'win'; t.exit = hitStop ? t.stop : t.target; t.closedAt = (b.t) * 1000; done = true; break;
        }
      }
      if (!done && bars.length && Date.now() - t.openedAt * 1000 > MAX_HOURS * 3600000) { t.status = 'timeout'; t.exit = bars[bars.length - 1].c; t.closedAt = Date.now(); done = true; }
      if (done) { t.pnl = Math.round(money(t, t.exit) * 100) / 100; t.r = Math.round(((t.dir === 'long' ? t.exit - t.fill : t.fill - t.exit) / Math.abs(t.fill - t.stop)) * 100) / 100; changed = true; }
    }
    if (changed) persist();
  }

  // Called after every background scan with the current setups. Rules left empty (null) fall back to the Auto-Trade limits.
  async function tick(setups, riskUsdDefault, now = Date.now()) {
    await resolve();
    if (!st.enabled) return;
    const g = brokerConfig();
    const cfg = { maxTrades: st.maxTrades ?? g.maxTrades, maxDailyLoss: st.maxDailyLoss ?? g.maxDailyLoss, maxContracts: st.maxContracts ?? g.maxContracts };
    const riskUsd = st.riskUsd ?? riskUsdDefault;
    for (const s of setups) {
      if (s.status !== 'CONFIRMED' || st.trades.some((t) => t.id === s.id)) continue;
      if ((st.markets || []).length && !st.markets.includes(s.symbol)) continue;
      if ((st.kinds || []).length && !st.kinds.includes(s.type)) continue;
      if ((st.tfs || []).length && !st.tfs.includes(s.tf)) continue; // outside the strategy's timeframes
      if (st.minRR != null && !(s.rr >= st.minRR)) continue;
      const age = now - s.signal.closesAt;
      if (age < -5000 || age > 120000) continue;       // same freshness rule as the live bot
      const spec = CONTRACTS[s.symbol]; if (!spec) continue;
      const day = today(now);
      let filterWhy = null;
      let via = null;
      if ((st.required || []).length || (st.combos || []).length) {
        try {
          const raw = await liveRaw(s);
          const miss = raw ? failed(raw, st.required || [], st.th || DEFAULT_TH) : ['no data'];
          if (miss.length) filterWhy = `filters not met: ${miss.join(', ')}`;
          else if ((st.combos || []).length) { const hit = st.combos.find((c) => !failed(raw, c.keys, c.th).length); if (hit) via = comboName(hit); else filterWhy = 'no filter set matched'; }
        } catch { filterWhy = 'filters could not be checked'; }
      }
      const todays = st.trades.filter((t) => today(t.takenAt) === day);
      const log = (why) => { st.trades.unshift({ id: s.id, symbol: s.symbol, name: s.name, tf: s.tf, dir: s.dir, label: s.label, status: 'skipped', why, takenAt: now, pnl: 0 }); st.trades = st.trades.slice(0, 500); persist(); };
      if (filterWhy) { log(filterWhy); continue; }
      const taken = todays.filter((t) => t.status !== 'skipped');
      if (taken.length >= cfg.maxTrades) { log(`max ${cfg.maxTrades} trades per day`); continue; }
      const lossToday = taken.filter((t) => t.status !== 'open').reduce((a, t) => a + Math.min(0, t.pnl || 0), 0);
      if (-lossToday >= cfg.maxDailyLoss) { log(`daily loss limit $${cfg.maxDailyLoss} reached`); continue; }
      if (st.trades.filter((t) => t.status === 'open').length >= (st.maxOpen || 1)) { log(`max ${st.maxOpen || 1} open trade${(st.maxOpen || 1) > 1 ? 's' : ''} reached`); continue; }
      const slip = st.slipTicks * spec.tick;
      const fill = s.dir === 'long' ? s.entry + slip : s.entry - slip;
      const riskPts = Math.abs(fill - s.stop), rewardPts = Math.abs(s.target - fill);
      const beyond = s.dir === 'long' ? !(s.stop < fill && fill < s.target) : !(s.target < fill && fill < s.stop);
      let qty = Math.min(cfg.maxContracts, Math.max(st.minOne === true ? 1 : 0, Math.floor(riskUsd / (riskPts * spec.pointValue))));
      if (beyond || !(riskPts > 0)) { log('price already past the stop or target'); continue; }
      const closedNet = st.trades.filter((t) => ['win', 'loss', 'timeout'].includes(t.status)).reduce((a, t) => a + t.pnl, 0);
      const levMax = leverageMax(st.leverage?.[s.symbol], (st.startBalance ?? 10000) + closedNet, fill, spec.pointValue);
      if (levMax < 1) { log(`leverage cap ${st.leverage[s.symbol]}x too low for one contract`); continue; }
      qty = Math.min(qty, levMax);
      if (qty < 1) { log(`stop is ${riskPts.toFixed(2)} pts; $${riskUsd} risk allows at most ${(riskUsd / spec.pointValue).toFixed(2)} pts with one contract`); continue; }
      st.trades.unshift({ id: s.id, symbol: s.symbol, name: s.name, tf: s.tf, dir: s.dir, label: s.label, qty, fill, stop: s.stop, target: s.target, rr: rewardPts / riskPts, openedAt: Math.ceil(s.signal.closesAt / 1000), takenAt: now, via, status: 'open', pnl: null, r: null });
      st.trades = st.trades.slice(0, 500);
      persist();
    }
  }

  function stats() {
    const closed = st.trades.filter((t) => ['win', 'loss', 'timeout'].includes(t.status));
    const net = closed.reduce((a, t) => a + t.pnl, 0);
    const wins = closed.filter((t) => t.pnl > 0).length;
    const day = today(); const dayNet = closed.filter((t) => today(t.closedAt) === day).reduce((a, t) => a + t.pnl, 0);
    let peak = 0, eq = 0, dd = 0; for (const t of [...closed].sort((a, b) => a.closedAt - b.closedAt)) { eq += t.pnl; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
    const gp = closed.filter((t) => t.pnl > 0).reduce((a, t) => a + t.pnl, 0), gl = -closed.filter((t) => t.pnl < 0).reduce((a, t) => a + t.pnl, 0);
    return {
      config: config(), closed: closed.length, open: st.trades.filter((t) => t.status === 'open').length, wins, winRate: closed.length ? wins / closed.length : null,
      startBalance: st.startBalance ?? 10000, balance: Math.round(((st.startBalance ?? 10000) + net) * 100) / 100, skipped: st.trades.filter((t) => t.status === 'skipped').length,
      net: Math.round(net * 100) / 100, today: Math.round(dayNet * 100) / 100, maxDrawdown: Math.round(dd * 100) / 100,
      avgR: closed.length ? Math.round(closed.reduce((a, t) => a + (t.r || 0), 0) / closed.length * 100) / 100 : null,
      profitFactor: gl > 0 ? Math.round(gp / gl * 100) / 100 : null,
      trades: st.trades.slice(0, 100),
    };
  }
  return { config, setConfig, reset, wipe, resolve, tick, stats, hasTrades: () => st.trades.length > 0 };
}

// The original single paper account (kept so existing data and tests keep working).
const main = createPaperBot('paperbot.json');
export const mainBot = main;
export const paperBotConfig = main.config;
export const setPaperBotConfig = main.setConfig;
export const resetPaperBot = main.reset;
export const resolvePaperBot = main.resolve;
export const paperBotTick = main.tick;
export const paperBotStats = main.stats;
