// Replays recent history through the same rules as the live bot and reports the simulated profit and loss.
// Rules applied: confirmed signal candle (the candle after the setup closes beyond it), minimum reward:risk, risk-based size capped by
// max contracts, one position at a time, max trades per day, daily loss limit, fees and slippage.
// Not applied: the "hide setups whose own history says the signal candle hurts" filter, because that statistic is computed on the same data
// and would leak the future into the replay. So the live app may show fewer setups than this replay takes.
import { MARKETS, TIMEFRAMES, bySymbol } from './markets.js';
import { getCandles } from './providers.js';
import { computeIndicators, findPivots } from './indicators.js';
import { makeCtx, detect, signalPrinted } from './setups.js';
import { CONTRACTS } from './broker.js';
import { leverageMax } from './paperbot.js';
import { HTF, rawFeatures, failed } from './filters.js';

const MAX_HOURS = 12;
const et = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

export async function runBacktest({ markets, tfs, days = 30, riskUsd = 100, minRR = 1.5, cfg, fee = 1, slipTicks = 1, minOne = false, leverage = {}, startBalance = 10000, maxOpen = 1, required = [], th = null, onlyTfs = [], onlyKinds = [], combos = [] }) {
  days = Math.min(365, Math.max(1, Math.round(days)));
  const since = Date.now() / 1000 - days * 86400;
  const syms = (markets?.length ? markets : MARKETS.map((m) => m.symbol)).filter((s) => bySymbol.get(s) && CONTRACTS[s]);
  const tfKeys = (tfs?.length ? tfs : Object.keys(TIMEFRAMES)).filter((t) => TIMEFRAMES[t]);
  const events = []; const coverage = [];
  const needHtf = required.includes('htf');
  for (const sym of syms) {
    const cache = {};
    const load = async (tf) => { if (cache[tf]) return cache[tf]; const c = await getCandles(sym, tf, { long: true }); const ind = computeIndicators(c); return (cache[tf] = { c, ind, ctx: makeCtx(c, ind, findPivots(c)) }); };
    for (const tf of tfKeys) {
      let d; try { d = await load(tf); } catch (e) { coverage.push({ symbol: sym, tf, error: e.message }); continue; }
      const { c, ind, ctx } = d, sec = TIMEFRAMES[tf].sec;
      let h = null; if ((required.length || combos.length) && HTF[tf]) { try { h = await load(HTF[tf]); } catch {} }
      const hsec = h ? TIMEFRAMES[HTF[tf]].sec : 0; let hp = -1;
      coverage.push({ symbol: sym, tf, from: c[0].t * 1000, to: c[c.length - 1].t * 1000, bars: c.length });
      for (let i = 61; i < c.length; i++) {
        if (h) { while (hp + 1 < h.c.length && h.c[hp + 1].t + hsec <= c[i].t + sec) hp++; }
        if (c[i].t < since) continue;
        for (const s of detect(ctx, i - 1)) {
          if (onlyKinds.length && !onlyKinds.includes(s.type)) continue;
          if (!signalPrinted(s, c[i])) continue;
          const entry = c[i].c, sign = s.dir === 'long' ? 1 : -1;
          const risk = (entry - s.stop) * sign, reward = (s.target - entry) * sign;
          if (!(risk > 0) || reward / risk < Math.max(1, minRR)) continue;
          let miss = [];
          if (required.length || combos.length) {
            const raw = rawFeatures({ c, ind, i, long: sign === 1, tfSec: sec, h, hp, confluence: s.confluence, rr: reward / risk });
            miss = failed(raw, required, th || undefined);
            if (!miss.length && combos.length && !combos.some((cb) => !failed(raw, cb.keys, cb.th).length)) miss = ['no filter set matched'];
          }
          events.push({ t: c[i].t + sec, symbol: sym, tf, dir: s.dir, label: s.label, type: s.type, entry, stop: s.stop, target: s.target, conf: s.confluence, c, i, sec, miss });
        }
      }
    }
  }
  events.sort((a, b) => a.t - b.t || b.conf - a.conf);

  const simulate = (fee, slipTicks) => {
  const trades = []; const skipped = {};
  const skip = (why) => { skipped[why] = (skipped[why] || 0) + 1; };
  const openCloses = [];
  const perDay = new Map();
  for (const e of events) {
    if (onlyTfs.length && !onlyTfs.includes(e.tf)) { skip('timeframe not in the strategy'); continue; }
    if (e.miss && e.miss.length) { skip(`filters not met: ${e.miss.join(', ')}`); continue; }
    if (openCloses.filter((x) => x > e.t).length >= maxOpen) { skip(maxOpen > 1 ? `max ${maxOpen} open trades reached` : 'another position was open'); continue; }
    const spec = CONTRACTS[e.symbol]; const day = et(e.t * 1000);
    const d = perDay.get(day) || { n: 0, loss: 0 }; perDay.set(day, d);
    if (d.n >= cfg.maxTrades) { skip('max trades per day'); continue; }
    if (-d.loss >= cfg.maxDailyLoss) { skip('daily loss limit'); continue; }
    const slip = slipTicks * spec.tick, long = e.dir === 'long';
    const fill = long ? e.entry + slip : e.entry - slip;
    const riskPts = Math.abs(fill - e.stop);
    if (long ? !(e.stop < fill && fill < e.target) : !(e.target < fill && fill < e.stop)) { skip('price already past stop or target'); continue; }
    let qty = Math.min(cfg.maxContracts, Math.max(minOne ? 1 : 0, Math.floor(riskUsd / (riskPts * spec.pointValue))));
    const levMax = leverageMax(leverage[e.symbol], startBalance + trades.reduce((a, t) => a + t.pnl, 0), fill, spec.pointValue);
    if (levMax < 1) { skip('leverage cap too low for one contract'); continue; }
    qty = Math.min(qty, levMax);
    if (qty < 1) { skip(`stop too wide: one contract risks more than $${riskUsd}`); continue; }
    let exit = null, status = null, closedAt = null;
    for (let j = e.i + 1; j < e.c.length; j++) {
      const b = e.c[j];
      const hitStop = long ? b.l <= e.stop : b.h >= e.stop, hitTgt = long ? b.h >= e.target : b.l <= e.target;
      if (hitStop || hitTgt) { status = hitStop ? 'loss' : 'win'; exit = hitStop ? e.stop : e.target; closedAt = b.t + e.sec; break; }
      if (b.t + e.sec - e.t > MAX_HOURS * 3600) { status = 'timeout'; exit = b.c; closedAt = b.t + e.sec; break; }
    }
    if (exit == null) { skip('still open at the end of the data'); continue; }
    const pnl = Math.round(((long ? exit - fill : fill - exit) * spec.pointValue * qty - fee * qty) * 100) / 100;
    const r = Math.round(((long ? exit - fill : fill - exit) / riskPts) * 100) / 100;
    d.n++; if (pnl < 0) d.loss += pnl;
    openCloses.push(closedAt);
    trades.push({ t: e.t * 1000, closedAt: closedAt * 1000, symbol: e.symbol, name: bySymbol.get(e.symbol).name, tf: e.tf, dir: e.dir, label: e.label, type: e.type, qty, fill, stop: e.stop, target: e.target, exit, status, pnl, r });
  }
  return { trades, skipped };
  };
  const { trades, skipped } = simulate(fee, slipTicks);
  const free = simulate(0, 0).trades; // same rules with no fees or slippage, to show what costs take
  const freeNet = free.reduce((a, t) => a + t.pnl, 0);

  const net = trades.reduce((a, t) => a + t.pnl, 0);
  const wins = trades.filter((t) => t.pnl > 0).length;
  const gp = trades.filter((t) => t.pnl > 0).reduce((a, t) => a + t.pnl, 0), gl = -trades.filter((t) => t.pnl < 0).reduce((a, t) => a + t.pnl, 0);
  let eq = 0, peak = 0, dd = 0; const curve = [];
  for (const t of trades) { eq += t.pnl; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); curve.push(Math.round(eq * 100) / 100); }
  const group = (key) => { const m = {}; for (const t of trades) { const g = (m[t[key]] ||= { n: 0, net: 0, wins: 0 }); g.n++; g.net += t.pnl; if (t.pnl > 0) g.wins++; } return Object.entries(m).map(([k, g]) => ({ key: k, n: g.n, net: Math.round(g.net * 100) / 100, winRate: g.wins / g.n })).sort((a, b) => b.net - a.net); };
  const dayNet = new Map(); for (const t of trades) { const k = et(t.closedAt); dayNet.set(k, (dayNet.get(k) || 0) + t.pnl); }
  return {
    days, signals: events.length, trades: trades.length, wins, winRate: trades.length ? wins / trades.length : null,
    net: Math.round(net * 100) / 100, noCosts: { trades: free.length, net: Math.round(freeNet * 100) / 100 }, maxDrawdown: Math.round(dd * 100) / 100, profitFactor: gl > 0 ? Math.round(gp / gl * 100) / 100 : null,
    avgR: trades.length ? Math.round(trades.reduce((a, t) => a + t.r, 0) / trades.length * 100) / 100 : null,
    bestDay: dayNet.size ? Math.round(Math.max(...dayNet.values()) * 100) / 100 : null, worstDay: dayNet.size ? Math.round(Math.min(...dayNet.values()) * 100) / 100 : null,
    stats: (() => { const w = trades.filter((t) => t.pnl > 0), l = trades.filter((t) => t.pnl <= 0); const avg = (a, f) => (a.length ? a.reduce((x, t) => x + f(t), 0) / a.length : null); const aw = avg(w, (t) => t.r), al = avg(l, (t) => Math.abs(t.r)); return { avgWinR: aw == null ? null : Math.round(aw * 100) / 100, avgLossR: al == null ? null : Math.round(al * 100) / 100, breakEvenWinRate: aw != null && al != null ? Math.round(al / (aw + al) * 1000) / 1000 : null, avgWin: avg(w, (t) => t.pnl) == null ? null : Math.round(avg(w, (t) => t.pnl) * 100) / 100, avgLoss: avg(l, (t) => t.pnl) == null ? null : Math.round(avg(l, (t) => t.pnl) * 100) / 100 }; })(),
    byMarket: group('name'), byTimeframe: group('tf'), bySetup: group('label').slice(0, 12), curve, skipped,
    recent: trades.slice(-40).reverse(), coverage,
    assumptions: { maxOpen, required, combos: combos.length, riskUsd, minRR, fee, slipTicks, maxContracts: cfg.maxContracts, maxTradesPerDay: cfg.maxTrades, maxDailyLoss: cfg.maxDailyLoss },
  };
}
