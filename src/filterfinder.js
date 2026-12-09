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

export async function findFilters({ minRR = 1.5, fee = 1, slipTicks = 1, shuffles = 60, sweepKeys = null, pool = null } = {}) {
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
    const G = { vol: [0.8, 1.0, 1.2, 1.5, 2.0, 2.5, 3.0], conf: [40, 50, 55, 60, 65, 70, 75, 80], rr: [1.5, 2, 2.5, 3, 3.5, 4] };
    const grid = { vol: keys.includes('vol') ? G.vol : [DEFAULT_TH.vol], conf: keys.includes('conf') ? G.conf : [DEFAULT_TH.conf], rr: keys.includes('rr') ? G.rr : [DEFAULT_TH.rr] };
    const out = UNIVERSES.map(([name, tfs]) => {
      const T = rows.filter((x) => tfs.includes(x.tf)).sort((a, b) => a.t - b.t); const lines = [];
      const split = T.length ? T[0].t + (T[T.length - 1].t - T[0].t) * 0.6 : 0;
      const e = (arr) => (arr.length ? arr.reduce((q, x) => q + x.r, 0) / arr.length : null);
      grid.vol.forEach((vol, iv) => grid.conf.forEach((conf, ic) => grid.rr.forEach((rr, ir) => {
        applyTh({ vol, conf, rr }); const a = T.filter((x) => (x.mask & need) === need), A = a.filter((x) => x.t < split), B = a.filter((x) => x.t >= split);
        lines.push({ iv, ic, ir, vol: keys.includes('vol') ? vol : null, conf: keys.includes('conf') ? conf : null, rr: keys.includes('rr') ? rr : null, n: a.length, nA: A.length, nB: B.length, win: a.length ? Math.round(a.filter((x) => x.r > 0).length / a.length * 100) : null, e: e(a), eA: e(A), eB: e(B) });
      })));
      // plateau: average result of the neighbouring settings. A real edge has good neighbours; a lucky spike does not.
      for (const l of lines) { const nb = lines.filter((m) => m !== l && Math.abs(m.iv - l.iv) + Math.abs(m.ic - l.ic) + Math.abs(m.ir - l.ir) === 1 && m.n >= 20); l.plateau = nb.length ? nb.reduce((q, m) => q + m.e, 0) / nb.length : null; }
      const ok = lines.filter((l) => l.n >= 30 && l.nA >= 10 && l.nB >= 10).map((l) => ({ ...l, worst: Math.min(l.eA, l.eB) })).sort((x, y) => y.worst - x.worst);
      const fin = (l) => ({ keys, th: { vol: l.vol ?? DEFAULT_TH.vol, conf: l.conf ?? DEFAULT_TH.conf, rr: l.rr ?? DEFAULT_TH.rr }, vol: l.vol, conf: l.conf, rr: l.rr, n: l.n, win: l.win, exp: r2(l.e), earlier: r2(l.eA), later: r2(l.eB), plateau: l.plateau == null ? null : r2(l.plateau) });
      const dflt = lines.find((l) => (l.vol ?? DEFAULT_TH.vol) === DEFAULT_TH.vol && (l.conf ?? DEFAULT_TH.conf) === DEFAULT_TH.conf && (l.rr ?? DEFAULT_TH.rr) === DEFAULT_TH.rr);
      return { name, signals: T.length, settingsTested: lines.length, qualified: ok.length, best: ok.slice(0, 6).map(fin), positive: ok.filter((l) => l.e > 0).length, defaults: dflt ? fin(dflt) : null };
    });
    return { sweep: out, keys };
  }
  // EVERY subset of the 9 filters, and for each subset every value of the numeric thresholds it uses.
  const GV = [1.0, 1.2, 1.5, 2.0], GC = [55, 65, 75], GR = [2, 2.5, 3];
  const THS = []; for (const vol of GV) for (const conf of GC) for (const rr of GR) THS.push({ vol, conf, rr });
  const bit = (k) => 1 << FILTERS.findIndex(([x]) => x === k);
  for (const x of rows) x.masks = THS.map((th) => { const f = flagsOf(x.raw, th); let m = 0; FILTERS.forEach(([k], b) => { if (f[k]) m |= 1 << b; }); return m; });
  const defTi = THS.findIndex((t) => t.vol === 1.2 && t.conf === 65 && t.rr === 2.5);
  const combos = [{ m: 0, ti: defTi }];
  for (let m = 1; m < (1 << FILTERS.length); m++) {
    const uV = m & bit('vol'), uC = m & bit('conf'), uR = m & bit('rr');
    for (let ti = 0; ti < THS.length; ti++) { const t = THS[ti]; if ((!uV && t.vol !== 1.2) || (!uC && t.conf !== 65) || (!uR && t.rr !== 2.5)) continue; combos.push({ m, ti }); }
  }
  if (pool && pool.length) { const pm = pool.reduce((a, k) => a | (FILTERS.some(([x]) => x === k) ? bit(k) : 0), 0); if (pm) { const keep = combos.filter((c) => c.m === 0 || (c.m & ~pm) === 0); combos.length = 0; combos.push(...keep); } }
  const m_has = (m, k) => (m & bit(k)) !== 0;
  const keysOf = (m) => FILTERS.filter((_, b) => m & (1 << b)).map(([k]) => k);
  const label = (c) => { if (c.m === 0) return 'No filters'; const t = THS[c.ti]; return keysOf(c.m).map((k) => (k === 'vol' ? `vol ${t.vol}x` : k === 'conf' ? `conf ${t.conf}` : k === 'rr' ? `R:R ${t.rr}` : k)).join(' + '); };
  const universe = (name, tfs, note) => {
    const T = rows.filter((x) => tfs.includes(x.tf)).sort((a, b) => a.t - b.t);
    if (T.length < 40) return { name, note, signals: T.length, results: [] };
    const split = T[0].t + (T[T.length - 1].t - T[0].t) * 0.6;
    const score = (arr, c) => { let nA = 0, sA = 0, nB = 0, sB = 0, w = 0; for (const x of arr) { if ((x.masks[c.ti] & c.m) !== c.m) continue; if (x.t < split) { nA++; sA += x.r; } else { nB++; sB += x.r; } if (x.r > 0) w++; } return { n: nA + nB, nA, nB, eA: nA ? sA / nA : null, eB: nB ? sB / nB : null, e: nA + nB ? (sA + sB) / (nA + nB) : null, win: nA + nB ? w / (nA + nB) : null }; };
    const worst = (s) => (s.nA >= 10 && s.nB >= 10 && s.n >= 30 ? Math.min(s.eA, s.eB) : -9);
    const res = combos.map((c) => ({ c, s: score(T, c) }));
    const best = res.map((x) => ({ ...x, w: worst(x.s) })).filter((x) => x.w > -9).sort((a, b) => b.w - a.w);
    // shuffle test: if the filters carried no information, how good would the best combination look by luck?
    const rs = T.map((x) => x.r); let beat = 0; const topW = best.length ? best[0].w : -9;
    for (let k = 0; k < shuffles; k++) {
      for (let i = rs.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [rs[i], rs[j]] = [rs[j], rs[i]]; }
      const S = T.map((x, i) => ({ t: x.t, masks: x.masks, r: rs[i] })); let bw = -9;
      for (const c of combos) { const w = worst(score(S, c)); if (w > bw) bw = w; }
      if (bw >= topW) beat++;
    }
    const base = res[0].s;
    const fmt = (x) => ({ filters: label(x.c), keys: keysOf(x.c.m), th: THS[x.c.ti], n: x.s.n, win: Math.round(x.s.win * 100), exp: r2(x.s.e), earlier: x.s.eA == null ? null : r2(x.s.eA), later: x.s.eB == null ? null : r2(x.s.eB), worstHalf: r2(x.w) });
    // Combined strategy: the filters that appear in at least half of the best results, with the median of the thresholds those results used.
    let consensus = null;
    const top = best.slice(0, 8);
    if (top.length >= 3) {
      const cnt = {}; for (const x of top) for (const k of keysOf(x.c.m)) cnt[k] = (cnt[k] || 0) + 1;
      const ck = FILTERS.map(([k]) => k).filter((k) => cnt[k] >= Math.ceil(top.length / 2));
      const med = (k) => { const v = top.filter((x) => m_has(x.c.m, k)).map((x) => THS[x.c.ti][k]).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : DEFAULT_TH[k]; };
      const th = { vol: med('vol'), conf: med('conf'), rr: med('rr') };
      if (ck.length) {
        const pass = T.filter((x) => { const f = flagsOf(x.raw, th); return ck.every((k) => f[k]); }), A = pass.filter((x) => x.t < split), B = pass.filter((x) => x.t >= split);
        const e = (a) => (a.length ? r2(a.reduce((q, x) => q + x.r, 0) / a.length) : null);
        consensus = { keys: ck, th, tfs, n: pass.length, win: pass.length ? Math.round(pass.filter((x) => x.r > 0).length / pass.length * 100) : null, exp: e(pass), earlier: e(A), later: e(B), usedIn: top.length };
      }
    }
    return { name, note, consensus, signals: T.length, combosTested: combos.length, qualified: best.length, baseline: { n: base.n, win: Math.round(base.win * 100), exp: r2(base.e) },
      luckChance: Math.round(beat / shuffles * 100), results: best.slice(0, 8).map(fmt) };
  };
  return {
    filters: FILTERS.map(([k, d]) => ({ key: k, desc: d })),
    universes: UNIVERSES.map(([n, t, no]) => universe(n, t, no)),
    assumptions: { minRR, fee, slipTicks },
  };
}
