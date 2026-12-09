// Filter finder: for every signal, records which "congruency" filters were true when the signal candle printed (trend, higher-timeframe agreement,
// momentum, volume, session, ...), then tests every combination of up to 3 filters. A combination is scored by its WORSE half: the R per trade
// on an earlier period and on a later period it was not picked from. A shuffle test then asks how often pure luck would produce a score this
// good among this many combinations. It cannot make a trade "always win": it shows which filters, if any, genuinely raise the odds.
import { MARKETS, TIMEFRAMES } from './markets.js';
import { getCandles } from './providers.js';
import { computeIndicators, findPivots } from './indicators.js';
import { makeCtx, detect, signalPrinted } from './setups.js';
import { CONTRACTS } from './broker.js';
import { FILTERS, HTF, DEFAULT_TH, rawFeatures, flagsOf } from './filters.js';
export { FILTERS };

const MAX_HOURS = 12;
const r2 = (v) => Math.round(v * 100) / 100;

export async function findFilters({ minRR = 1.5, fee = 1, slipTicks = 1, shuffles = 150, sweepKeys = null } = {}) {
  const syms = MARKETS.map((m) => m.symbol).filter((s) => CONTRACTS[s]);
  const rows = [];
  for (const sym of syms) {
    const data = {};
    for (const tf of Object.keys(TIMEFRAMES)) { try { const c = await getCandles(sym, tf, { long: true }); if (c.length >= 70) { const ind = computeIndicators(c); data[tf] = { c, ind, ctx: makeCtx(c, ind, findPivots(c)) }; } } catch {} }
    for (const [tf, d] of Object.entries(data)) {
      const { c, ind, ctx } = d, spec = CONTRACTS[sym], sec = TIMEFRAMES[tf].sec;
      const h = HTF[tf] && data[HTF[tf]]; const hsec = h ? TIMEFRAMES[HTF[tf]].sec : 0;
      let hp = -1;
      for (let i = 61; i < c.length; i++) {
        const sigs = detect(ctx, i - 1).filter((s) => signalPrinted(s, c[i]));
        if (!sigs.length) continue;
        const closeAt = c[i].t + sec;
        if (h) { while (hp + 1 < h.c.length && h.c[hp + 1].t + hsec <= closeAt) hp++; }
        for (const s of sigs) {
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
            if (b.t - c[i].t > MAX_HOURS * 3600) { exit = b.c; break; }
          }
          if (exit == null) continue;
          const raw = rawFeatures({ c, ind, i, long, tfSec: sec, h, hp, confluence: s.confluence, rr: reward / risk });
          rows.push({ t: c[i].t, tf, raw, long, sym, r: (exit - fill) * sign / risk - fee / (risk * spec.pointValue) });
        }
      }
    }
  }
  const applyTh = (th) => { for (const x of rows) { const f = flagsOf(x.raw, th); let m = 0; FILTERS.forEach(([k], b) => { if (f[k]) m |= 1 << b; }); x.mask = m; } };
  applyTh(DEFAULT_TH);
  const UNIVERSES = [['Hourly and 4-hour (about a year)', ['1h', '4h'], 'Longest history, so the earlier and later periods are real.'], ['5m, 15m and 30m (about 60 days)', ['5m', '15m', '30m'], 'Short history: treat as a weaker clue.']];
  if (sweepKeys) { // robustness check: does the edge survive when the numeric thresholds move?
    const keys = sweepKeys.filter((k) => FILTERS.some(([x]) => x === k)); const need = keys.reduce((m, k) => m | (1 << FILTERS.findIndex(([x]) => x === k)), 0);
    const grid = { vol: keys.includes('vol') ? [1.0, 1.2, 1.5, 2.0] : [DEFAULT_TH.vol], conf: keys.includes('conf') ? [50, 55, 65, 75] : [DEFAULT_TH.conf], rr: keys.includes('rr') ? [2, 2.5, 3] : [DEFAULT_TH.rr] };
    const out = UNIVERSES.map(([name, tfs]) => {
      const T = rows.filter((x) => tfs.includes(x.tf)).sort((a, b) => a.t - b.t); const lines = [];
      const split = T.length ? T[0].t + (T[T.length - 1].t - T[0].t) * 0.6 : 0;
      for (const vol of grid.vol) for (const conf of grid.conf) for (const rr of grid.rr) {
        applyTh({ vol, conf, rr }); const a = T.filter((x) => (x.mask & need) === need); const e = (arr) => (arr.length ? r2(arr.reduce((q, x) => q + x.r, 0) / arr.length) : null);
        lines.push({ vol: keys.includes('vol') ? vol : null, conf: keys.includes('conf') ? conf : null, rr: keys.includes('rr') ? rr : null, n: a.length, win: a.length ? Math.round(a.filter((x) => x.r > 0).length / a.length * 100) : null, exp: e(a), earlier: e(a.filter((x) => x.t < split)), later: e(a.filter((x) => x.t >= split)) });
      }
      return { name, signals: T.length, lines };
    });
    return { sweep: out, keys };
  }
  const combos = [0]; // 0 = no filter (baseline)
  const nF = FILTERS.length;
  for (let a = 0; a < nF; a++) { combos.push(1 << a); for (let b = a + 1; b < nF; b++) { combos.push((1 << a) | (1 << b)); for (let c3 = b + 1; c3 < nF; c3++) combos.push((1 << a) | (1 << b) | (1 << c3)); } }
  const label = (m) => m === 0 ? 'No filters' : FILTERS.filter((_, b) => m & (1 << b)).map(([k]) => k).join(' + ');
  const universe = (name, tfs, note) => {
    const T = rows.filter((x) => tfs.includes(x.tf)).sort((a, b) => a.t - b.t);
    if (T.length < 40) return { name, note, signals: T.length, results: [] };
    const split = T[0].t + (T[T.length - 1].t - T[0].t) * 0.6;
    const score = (arr, m) => { let nA = 0, sA = 0, nB = 0, sB = 0, w = 0; for (const x of arr) { if ((x.mask & m) !== m) continue; if (x.t < split) { nA++; sA += x.r; } else { nB++; sB += x.r; } if (x.r > 0) w++; } return { n: nA + nB, nA, nB, eA: nA ? sA / nA : null, eB: nB ? sB / nB : null, e: nA + nB ? (sA + sB) / (nA + nB) : null, win: nA + nB ? w / (nA + nB) : null }; };
    const worst = (s) => (s.nA >= 10 && s.nB >= 10 && s.n >= 30 ? Math.min(s.eA, s.eB) : -9);
    const res = combos.map((m) => ({ m, s: score(T, m) }));
    const best = res.map((x) => ({ ...x, w: worst(x.s) })).filter((x) => x.w > -9).sort((a, b) => b.w - a.w);
    // shuffle test: if the filters carried no information, how good would the best combination look by luck?
    const rs = T.map((x) => x.r); let beat = 0; const topW = best.length ? best[0].w : -9;
    for (let k = 0; k < shuffles; k++) {
      for (let i = rs.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [rs[i], rs[j]] = [rs[j], rs[i]]; }
      const S = T.map((x, i) => ({ t: x.t, mask: x.mask, r: rs[i] })); let bw = -9;
      for (const m of combos) { const w = worst(score(S, m)); if (w > bw) bw = w; }
      if (bw >= topW) beat++;
    }
    const base = res.find((x) => x.m === 0).s;
    const fmt = (x) => ({ filters: label(x.m), n: x.s.n, win: Math.round(x.s.win * 100), exp: r2(x.s.e), earlier: x.s.eA == null ? null : r2(x.s.eA), later: x.s.eB == null ? null : r2(x.s.eB), worstHalf: r2(x.w) });
    return { name, note, signals: T.length, combosTested: combos.length, qualified: best.length, baseline: { n: base.n, win: Math.round(base.win * 100), exp: r2(base.e) },
      luckChance: Math.round(beat / shuffles * 100), results: best.slice(0, 6).map(fmt) };
  };
  return {
    filters: FILTERS.map(([k, d]) => ({ key: k, desc: d })),
    universes: UNIVERSES.map(([n, t, no]) => universe(n, t, no)),
    assumptions: { minRR, fee, slipTicks },
  };
}
