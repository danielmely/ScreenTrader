// Filter finder: for every signal, records which "congruency" filters were true when the signal candle printed (trend, higher-timeframe agreement,
// momentum, volume, session, ...), then tests every combination of up to 3 filters. A combination is scored by its WORSE half: the R per trade
// on an earlier period and on a later period it was not picked from. A shuffle test then asks how often pure luck would produce a score this
// good among this many combinations. It cannot make a trade "always win": it shows which filters, if any, genuinely raise the odds.
import { MARKETS, TIMEFRAMES } from './markets.js';
import { getCandles } from './providers.js';
import { computeIndicators, findPivots } from './indicators.js';
import { makeCtx, detect, signalPrinted } from './setups.js';
import { CONTRACTS } from './broker.js';

const MAX_HOURS = 12;
const HTF = { '5m': '1h', '15m': '1h', '30m': '4h', '1h': '4h' };
export const FILTERS = [
  ['trend', 'Trend: price above EMA50 above EMA200 (for shorts, the reverse)'],
  ['super', 'Supertrend points the same way'],
  ['htf', 'Higher timeframe supertrend agrees'],
  ['vwap', 'Price on the right side of VWAP'],
  ['rsi', 'RSI has room (45-70 long, 30-55 short)'],
  ['vol', 'Volume at least 1.2x its 20-bar average'],
  ['conf', 'Confluence score 65 or more'],
  ['rr', 'Reward:risk 2.5 or more'],
  ['session', 'US regular session (9:30-16:00 ET)'],
];
const r2 = (v) => Math.round(v * 100) / 100;
const etHM = (sec) => { const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hour12: false, weekday: 'short' }).formatToParts(new Date(sec * 1000)); const g = (t) => p.find((x) => x.type === t)?.value; return { h: Number(g('hour')) % 24, m: Number(g('minute')), wd: g('weekday') }; };

export async function findFilters({ minRR = 1.5, fee = 1, slipTicks = 1, shuffles = 150 } = {}) {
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
          const px = c[i].c, rs = ind.rsi[i], hm = etHM(closeAt);
          const f = {
            trend: long ? px > ind.ema50[i] && ind.ema50[i] > ind.ema200[i] : px < ind.ema50[i] && ind.ema50[i] < ind.ema200[i],
            super: ind.st.dir[i] === sign,
            htf: !!(h && hp >= 0 && h.ind.st.dir[hp] === sign),
            vwap: Number.isFinite(ind.vwap[i]) && (long ? px > ind.vwap[i] : px < ind.vwap[i]),
            rsi: long ? rs >= 45 && rs <= 70 : rs >= 30 && rs <= 55,
            vol: ind.volRatio[i] >= 1.2,
            conf: s.confluence >= 65,
            rr: reward / risk >= 2.5,
            session: !['Sat', 'Sun'].includes(hm.wd) && (hm.h * 60 + hm.m) > 9 * 60 + 30 && (hm.h * 60 + hm.m) <= 16 * 60,
          };
          let mask = 0; FILTERS.forEach(([k], b) => { if (f[k]) mask |= 1 << b; });
          rows.push({ t: c[i].t, tf, mask, r: (exit - fill) * sign / risk - fee / (risk * spec.pointValue) });
        }
      }
    }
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
    universes: [
      universe('Hourly and 4-hour (about a year)', ['1h', '4h'], 'Longest history, so the earlier and later periods are real.'),
      universe('5m, 15m and 30m (about 60 days)', ['5m', '15m', '30m'], 'Short history: treat as a weaker clue.'),
    ],
    assumptions: { minRR, fee, slipTicks },
  };
}
