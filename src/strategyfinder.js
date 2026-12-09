// Strategy finder: tests every setup on every timeframe and market over the longest history available, one trade at a time in isolation,
// net of your fees and slippage, in R (multiples of the risked amount). Each group is judged on an earlier part of history (in-sample) and a
// later part it has never been tuned on (out-of-sample), plus how many separate quarters were profitable. Nothing is traded.
import { MARKETS, TIMEFRAMES, bySymbol } from './markets.js';
import { getCandles } from './providers.js';
import { computeIndicators, findPivots } from './indicators.js';
import { makeCtx, detect, signalPrinted } from './setups.js';
import { CONTRACTS } from './broker.js';

const MAX_HOURS = 12;
const r2 = (v) => Math.round(v * 100) / 100;

export async function findStrategies({ days = 365, minRR = 1.5, fee = 1, slipTicks = 1 } = {}) {
  days = Math.min(365, Math.max(30, Math.round(days)));
  const now = Date.now() / 1000, since = now - days * 86400;
  const syms = MARKETS.map((m) => m.symbol).filter((s) => CONTRACTS[s]);
  const tfKeys = Object.keys(TIMEFRAMES);
  const trades = []; const coverage = [];
  for (const sym of syms) for (const tf of tfKeys) {
    let c; try { c = await getCandles(sym, tf, { long: true }); } catch (e) { coverage.push({ symbol: sym, tf, error: e.message }); continue; }
    if (c.length < 70) continue;
    const spec = CONTRACTS[sym], sec = TIMEFRAMES[tf].sec;
    coverage.push({ symbol: sym, tf, from: c[0].t * 1000, to: c[c.length - 1].t * 1000, bars: c.length });
    const ctx = makeCtx(c, computeIndicators(c), findPivots(c));
    for (let i = 61; i < c.length; i++) {
      if (c[i].t < since) continue;
      for (const s of detect(ctx, i - 1)) {
        if (!signalPrinted(s, c[i])) continue;
        const long = s.dir === 'long', sign = long ? 1 : -1, slip = slipTicks * spec.tick;
        const fill = long ? c[i].c + slip : c[i].c - slip;
        if (long ? !(s.stop < fill && fill < s.target) : !(s.target < fill && fill < s.stop)) continue;
        const risk = (fill - s.stop) * sign, reward = (s.target - fill) * sign;
        if (!(risk > 0) || reward / risk < Math.max(1, minRR)) continue;
        let exit = null;
        for (let j = i + 1; j < c.length; j++) {
          const b = c[j];
          const hs = long ? b.l <= s.stop : b.h >= s.stop, ht = long ? b.h >= s.target : b.l <= s.target;
          if (hs || ht) { exit = hs ? s.stop : s.target; break; }
          if (b.t + sec - (c[i].t + sec) > MAX_HOURS * 3600) { exit = b.c; break; }
        }
        if (exit == null) continue;
        const feeR = fee / (risk * spec.pointValue);
        trades.push({ t: c[i].t, sym, tf, label: s.label, name: bySymbol.get(sym).name, r: (exit - fill) * sign / risk - feeR });
      }
    }
  }
  if (!trades.length) return { days, tested: 0, groups: [], coverage, note: 'No signals found.' };
  trades.sort((a, b) => a.t - b.t);
  const t0 = trades[0].t, t1 = trades[trades.length - 1].t, split = t0 + (t1 - t0) * 0.6, q = (t1 - t0) / 4 || 1;
  const stat = (a) => ({ n: a.length, exp: a.length ? r2(a.reduce((x, t) => x + t.r, 0) / a.length) : null, win: a.length ? Math.round(a.filter((t) => t.r > 0).length / a.length * 100) : null });
  const build = (keyFn) => {
    const m = new Map(); for (const t of trades) { const k = keyFn(t); if (!m.has(k)) m.set(k, []); m.get(k).push(t); }
    const out = [];
    for (const [key, a] of m) {
      if (a.length < 20) continue;
      const is = stat(a.filter((t) => t.t < split)), oos = stat(a.filter((t) => t.t >= split)), all = stat(a);
      const quarters = [0, 1, 2, 3].map((k) => a.filter((t) => t.t >= t0 + k * q && (k === 3 || t.t < t0 + (k + 1) * q))).filter((x) => x.length >= 3);
      const qPos = quarters.filter((x) => x.reduce((s, t) => s + t.r, 0) > 0).length;
      out.push({ key, all, inSample: is, outOfSample: oos, quartersPositive: qPos, quartersTested: quarters.length,
        robust: all.exp > 0 && is.n >= 8 && oos.n >= 8 && is.exp > 0 && oos.exp > 0 && quarters.length >= 3 && qPos >= Math.ceil(quarters.length * 0.75) });
    }
    return out.sort((x, y) => (y.outOfSample.exp ?? -9) - (x.outOfSample.exp ?? -9));
  };
  const groups = build((t) => `${t.label} · ${t.tf}`);
  return {
    days, tested: trades.length, combos: groups.length, baseline: stat(trades), from: t0 * 1000, to: t1 * 1000, splitAt: split * 1000,
    robust: groups.filter((g) => g.robust).slice(0, 10), top: groups.slice(0, 10), worst: groups.slice(-5).reverse(),
    bySetup: build((t) => t.label).slice(0, 12), byTimeframe: build((t) => t.tf), byMarket: build((t) => t.name),
    assumptions: { minRR, fee, slipTicks }, coverage,
  };
}
