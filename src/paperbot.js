// Paper trading bot: follows the same rules as the live auto-trader and takes every confirmed signal that passes them,
// then resolves each trade against real candles to show what the profit and loss would look like. No real orders are ever sent.
import { getCandles } from './providers.js';
import { CONTRACTS } from './broker.js';
import { brokerConfig } from './autotrade.js';
import { load, save } from './store.js';
import { liveRaw, failed, cleanKeys, cleanTh, DEFAULT_TH } from './filters.js';

const st = load('paperbot.json', { enabled: true, commission: 1.0, slipTicks: 1, startBalance: 10000, minOne: false, maxOpen: 1, required: [], tfs: [], th: DEFAULT_TH, leverage: {}, trades: [] });
const persist = () => save('paperbot.json', st);
const MAX_HOURS = 12; // a trade still open after this long is closed at the latest price
const today = (ms = Date.now()) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

export function paperBotConfig() { return { enabled: st.enabled, commission: st.commission, slipTicks: st.slipTicks, startBalance: st.startBalance ?? 10000, minOne: st.minOne === true, maxOpen: st.maxOpen || 1, required: st.required || [], tfs: st.tfs || [], th: st.th || DEFAULT_TH, leverage: st.leverage || {} }; }
export function setPaperBotConfig(b) {
  if ('enabled' in b) st.enabled = !!b.enabled;
  const c = Number(b.commission); if (Number.isFinite(c) && c >= 0 && c <= 50) st.commission = c;
  const k = Number(b.slipTicks); if (Number.isFinite(k) && k >= 0 && k <= 20) st.slipTicks = Math.round(k);
  if (b.leverage && typeof b.leverage === 'object') st.leverage = { ...b.leverage };
  { const mo = Math.round(Number(b.maxOpen)); if (Number.isFinite(mo) && mo >= 1 && mo <= 10) st.maxOpen = mo; }
  if ('required' in b) st.required = cleanKeys(b.required);
  if (b.th) st.th = cleanTh(b.th);
  if ('tfs' in b) st.tfs = Array.isArray(b.tfs) ? b.tfs.filter((x) => ['5m', '15m', '30m', '1h', '4h'].includes(x)) : [];
  if ('minOne' in b) st.minOne = !!b.minOne;
  const sb = Number(b.startBalance); if (Number.isFinite(sb) && sb >= 100 && sb <= 10000000) st.startBalance = Math.round(sb);
  persist();
}
// Leverage cap: position value (price x point value x contracts) may not exceed leverage x account balance. 0 or unset = no cap.
export function leverageMax(lev, balance, price, pointValue) { return lev > 0 ? Math.floor(lev * Math.max(0, balance) / (price * pointValue)) : Infinity; }
export function resetPaperBot() { st.trades = []; persist(); }

const money = (t, exit) => { const spec = CONTRACTS[t.symbol]; return ((t.dir === 'long' ? exit - t.fill : t.fill - exit) * spec.pointValue * t.qty) - st.commission * t.qty; };

export async function resolvePaperBot() {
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

// Called after every background scan with the setups that passed the minimum reward:risk filter.
export async function paperBotTick(setups, riskUsd, now = Date.now()) {
  await resolvePaperBot();
  if (!st.enabled) return;
  const cfg = brokerConfig();
  for (const s of setups) {
    if (s.status !== 'CONFIRMED' || st.trades.some((t) => t.id === s.id)) continue;
    if ((st.tfs || []).length && !st.tfs.includes(s.tf)) continue; // outside the strategy's timeframes
    const age = now - s.signal.closesAt;
    if (age < -5000 || age > 120000) continue;       // same freshness rule as the live bot
    const spec = CONTRACTS[s.symbol]; if (!spec) continue;
    const day = today(now);
    let filterWhy = null;
    if ((st.required || []).length) { try { const raw = await liveRaw(s); const miss = raw ? failed(raw, st.required, st.th || DEFAULT_TH) : ['no data']; if (miss.length) filterWhy = `filters not met: ${miss.join(', ')}`; } catch { filterWhy = 'filters could not be checked'; } }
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
    st.trades.unshift({ id: s.id, symbol: s.symbol, name: s.name, tf: s.tf, dir: s.dir, label: s.label, qty, fill, stop: s.stop, target: s.target, rr: rewardPts / riskPts, openedAt: Math.ceil(s.signal.closesAt / 1000), takenAt: now, status: 'open', pnl: null, r: null });
    st.trades = st.trades.slice(0, 500);
    persist();
  }
}

export function paperBotStats() {
  const closed = st.trades.filter((t) => ['win', 'loss', 'timeout'].includes(t.status));
  const net = closed.reduce((a, t) => a + t.pnl, 0);
  const wins = closed.filter((t) => t.pnl > 0).length;
  const day = today(); const dayNet = closed.filter((t) => today(t.closedAt) === day).reduce((a, t) => a + t.pnl, 0);
  let peak = 0, eq = 0, dd = 0; for (const t of [...closed].sort((a, b) => a.closedAt - b.closedAt)) { eq += t.pnl; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
  const gp = closed.filter((t) => t.pnl > 0).reduce((a, t) => a + t.pnl, 0), gl = -closed.filter((t) => t.pnl < 0).reduce((a, t) => a + t.pnl, 0);
  return {
    config: paperBotConfig(), closed: closed.length, open: st.trades.filter((t) => t.status === 'open').length, wins, winRate: closed.length ? wins / closed.length : null,
    startBalance: st.startBalance ?? 10000, balance: Math.round(((st.startBalance ?? 10000) + net) * 100) / 100, skipped: st.trades.filter((t) => t.status === 'skipped').length,
    net: Math.round(net * 100) / 100, today: Math.round(dayNet * 100) / 100, maxDrawdown: Math.round(dd * 100) / 100,
    avgR: closed.length ? Math.round(closed.reduce((a, t) => a + (t.r || 0), 0) / closed.length * 100) / 100 : null,
    profitFactor: gl > 0 ? Math.round(gp / gl * 100) / 100 : null,
    trades: st.trades.slice(0, 100),
  };
}
