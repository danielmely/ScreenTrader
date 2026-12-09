// Setup detection. A "setup" is evaluated on a CLOSED candle (the setup candle, index i).
// The "signal candle" is the NEXT candle (i+1): the setup only counts as confirmed if it closes the right way.

import { levelsAt, PIVOT_R } from './indicators.js';
import { patternsAt, closeLocation } from './patterns.js';

const fmt = (x) => (Math.abs(x) >= 100 ? x.toFixed(2) : Math.abs(x) >= 10 ? x.toFixed(3) : x.toFixed(5));

export const SETUP_LABELS = {
  level: 'Key-level rejection',
  pullback: 'Trend pullback to EMA',
  band: 'Bollinger band reversion',
  breakout: 'Level breakout',
  mapull: 'Pullback to a major moving average',
  cross: 'Moving-average cross',
  macd: 'MACD cross',
  stoch: 'Stochastic cross',
  rsidiv: 'RSI divergence',
  vwap: 'VWAP reclaim / loss',
  supertrend: 'Supertrend flip',
  donchian: '20-bar channel breakout',
  inside: 'Inside bar breakout',
  reversal: 'Candlestick reversal after a stretch',
  hs: 'Head and shoulders',
  double: 'Double top / bottom',
  triangle: 'Triangle breakout',
  fib: 'Fibonacci retracement pullback',
  volume: 'Volume surge breakout',
};

// Moving averages used for trend alignment and pullbacks.
const MA_LIST = [['EMA9', 'ema9'], ['EMA21', 'ema21'], ['EMA50', 'ema50'], ['EMA100', 'ema100'], ['EMA200', 'ema200'], ['SMA20', 'sma20'], ['SMA50', 'sma50'], ['SMA100', 'sma100'], ['SMA200', 'sma200']];

// Alternating swing highs/lows known at bar i (same-kind neighbours collapse to the extreme).
function zigzag(pivots, i, lookback = 150) {
  const pts = [];
  for (const p of pivots) {
    if (p.i + PIVOT_R > i) break;
    if (p.i < i - lookback) continue;
    const last = pts[pts.length - 1];
    if (last && last.kind === p.kind) { if (p.kind === 'H' ? p.price > last.price : p.price < last.price) pts[pts.length - 1] = p; }
    else pts.push(p);
  }
  return pts;
}

// Does candle `next` satisfy the signal-candle rules for this setup?
export function signalPrinted(setup, next) {
  if (!next) return false;
  const loc = closeLocation(next);
  if (setup.dir === 'long') return next.c > setup.trigger && next.c > next.o && loc >= 0.6 && next.l > setup.stop;
  return next.c < setup.trigger && next.c < next.o && loc <= 0.4 && next.h < setup.stop;
}

export function signalText(setup) {
  if (setup.dir === 'long')
    return `Next candle must close above ${fmt(setup.trigger)} as a green candle, closing in the top 40% of its range, without trading below ${fmt(setup.stop)}.`;
  return `Next candle must close below ${fmt(setup.trigger)} as a red candle, closing in the bottom 40% of its range, without trading above ${fmt(setup.stop)}.`;
}

// Smallest reward-to-risk a plan may have. The user's Trade settings set it (1 to 10); targets stretch to meet it.
let MIN_RR = 1.5;
export function setMinRR(v) { const n = Number(v); MIN_RR = Number.isFinite(n) ? Math.min(10, Math.max(1, n)) : 1.5; }
export const getMinRR = () => MIN_RR;

function buildPlan(dir, bar, levels, a, stopOverride, targetOverride) {
  const s = dir === 'long' ? 1 : -1;
  const entry = bar.c;
  let stop = stopOverride ?? (dir === 'long' ? bar.l - 0.25 * a : bar.h + 0.25 * a);
  let risk = Math.abs(entry - stop);
  if (risk < 0.6 * a) { stop = entry - s * 0.6 * a; risk = 0.6 * a; }
  if (risk > 3 * a) return null;
  const ahead = levels
    .filter((L) => (dir === 'long' ? L.price > entry : L.price < entry))
    .sort((x, y) => Math.abs(x.price - entry) - Math.abs(y.price - entry));
  if (ahead.length && Math.abs(ahead[0].price - entry) < MIN_RR * risk) return null; // a level is in the way
  const reach = Math.max(3, MIN_RR + 1);
  const far = ahead.find((L) => Math.abs(L.price - entry) <= reach * risk);
  let target = far ? far.price - s * 0.1 * a : entry + s * Math.max(2, MIN_RR) * risk;
  if (targetOverride != null) {
    const moved = (targetOverride - entry) * s;
    if (moved >= MIN_RR * risk) target = entry + s * Math.min(moved, reach * risk); // measured move, capped
  }
  const rr = Math.abs(target - entry) / risk;
  if (rr < MIN_RR - 1e-9) return null;
  return { entry, stop, target, risk, rr };
}

function trendPoints(ind, i, dir) {
  let pts = 0;
  const reasons = [];
  const up = ind.ema20[i] > ind.ema50[i];
  if (dir === 'long' ? up : ind.ema20[i] < ind.ema50[i]) { pts += 10; reasons.push(`EMA20 ${dir === 'long' ? 'above' : 'below'} EMA50 (trend with the trade)`); }
  if (Number.isFinite(ind.ema200[i])) {
    const c = ind.closeAt;
    if (dir === 'long' ? c[i] > ind.ema200[i] : c[i] < ind.ema200[i]) { pts += 5; reasons.push(`Price ${dir === 'long' ? 'above' : 'below'} EMA200`); }
  }
  return { pts, reasons };
}

// ctx = { c: candles, ind, pivots }
export function detect(ctx, i) {
  const { c, ind, pivots } = ctx;
  if (i < 60 || i >= c.length) return [];
  const a = ind.atr[i];
  if (!(a > 0) || !Number.isFinite(ind.ema50[i]) || !Number.isFinite(ind.bbL[i])) return [];
  const bar = c[i], prev = c[i - 1];
  const range = bar.h - bar.l;
  const levels = levelsAt(pivots, i, a);
  const pats = patternsAt(c, i);
  const out = [];

  const push = (type, dir, plan, conf, reasons, extra = {}) => {
    if (!plan) return;
    const tp = trendPoints(ind, i, dir);
    let aligned = 0, total = 0;
    for (const [, k] of MA_LIST) {
      if (!Number.isFinite(ind[k][i])) continue;
      total++;
      if (dir === 'long' ? bar.c > ind[k][i] : bar.c < ind[k][i]) aligned++;
    }
    if (total >= 5 && aligned / total >= 0.75) { tp.pts += 5; tp.reasons.push(`Price ${dir === 'long' ? 'above' : 'below'} ${aligned} of ${total} moving averages`); }
    const vr = ind.volRatio[i];
    if (Number.isFinite(vr) && vr >= 1.5 && type !== 'volume') { tp.pts += vr >= 2.5 ? 8 : 5; tp.reasons.push(`Volume ${vr.toFixed(1)}x the 20-bar average`); }
    const confluence = Math.min(100, Math.round(conf + tp.pts));
    out.push({
      type, label: SETUP_LABELS[type], dir, barIndex: i, barTime: bar.t,
      ...plan, atr: a, confluence, reasons: [...reasons, ...tp.reasons],
      trigger: dir === 'long' ? bar.h : bar.l, ...extra,
    });
  };

  for (const dir of ['long', 'short']) {
    const isLong = dir === 'long';
    const pat = pats.filter((p) => p.dir === dir).sort((x, y) => y.weight - x.weight)[0];

    // A) Key-level rejection
    const near = levels
      .filter((L) => (isLong ? L.price < bar.c : L.price > bar.c))
      .sort((x, y) => Math.abs(x.price - bar.c) - Math.abs(y.price - bar.c))[0];
    if (near && pat) {
      const touched = isLong
        ? bar.l <= near.price + 0.3 * a && bar.l >= near.price - 0.8 * a && bar.c > near.price
        : bar.h >= near.price - 0.3 * a && bar.h <= near.price + 0.8 * a && bar.c < near.price;
      if (touched) {
        const conf = 20 + Math.min(10, (near.touches - 2) * 5) + pat.weight;
        const reasons = [`${isLong ? 'Support' : 'Resistance'} at ${fmt(near.price)} (${near.touches} touches)`, pat.name];
        if (isLong ? bar.l < ind.bbL[i] : bar.h > ind.bbU[i]) { reasons.push('Poked through the Bollinger band and rejected'); }
        push('level', dir, buildPlan(dir, bar, levels, a), conf + (reasons.length > 2 ? 8 : 0), reasons);
      }
    }

    // B) Trend pullback to EMA20
    const trendOk = isLong
      ? ind.ema20[i] > ind.ema50[i] && bar.c > ind.ema50[i] && ind.ema20[i] > ind.ema20[i - 5]
      : ind.ema20[i] < ind.ema50[i] && bar.c < ind.ema50[i] && ind.ema20[i] < ind.ema20[i - 5];
    if (trendOk) {
      const touchedEma = isLong ? bar.l <= ind.ema20[i] + 0.2 * a && bar.c > ind.ema20[i] && bar.c > bar.o : bar.h >= ind.ema20[i] - 0.2 * a && bar.c < ind.ema20[i] && bar.c < bar.o;
      if (touchedEma) {
        const reasons = ['Pullback touched EMA20 and closed back with the trend'];
        let conf = 22;
        if (pat) { conf += pat.weight; reasons.push(pat.name); }
        push('pullback', dir, buildPlan(dir, bar, levels, a), conf, reasons);
      }
    }

    // C) Bollinger band reversion
    const bandHit = isLong
      ? (prev.c < ind.bbL[i - 1] || bar.l < ind.bbL[i]) && bar.c > ind.bbL[i] && ind.rsi[i] < 42 && bar.c > bar.o
      : (prev.c > ind.bbU[i - 1] || bar.h > ind.bbU[i]) && bar.c < ind.bbU[i] && ind.rsi[i] > 58 && bar.c < bar.o;
    if (bandHit) {
      const reasons = [`Closed back inside the ${isLong ? 'lower' : 'upper'} Bollinger band`, `RSI ${ind.rsi[i].toFixed(0)}`];
      let conf = 18 + (isLong ? (ind.rsi[i] < 32 ? 8 : 0) : (ind.rsi[i] > 68 ? 8 : 0));
      if (pat) { conf += pat.weight; reasons.push(pat.name); }
      push('band', dir, buildPlan(dir, bar, levels, a), conf, reasons);
    }

    // D) Level breakout (strong close through a level)
    if (range >= 1.0 * a) {
      const loc = closeLocation(bar);
      const broke = levels
        .filter((L) => L.touches >= 2 && (isLong ? prev.c <= L.price && bar.c > L.price + 0.1 * a : prev.c >= L.price && bar.c < L.price - 0.1 * a))
        .sort((x, y) => y.touches - x.touches)[0];
      if (broke && (isLong ? loc >= 0.7 : loc <= 0.3)) {
        const stopO = isLong ? Math.max(bar.l - 0.25 * a, broke.price - 0.6 * a) : Math.min(bar.h + 0.25 * a, broke.price + 0.6 * a);
        const reasons = [`Strong close through ${fmt(broke.price)} (${broke.touches} touches)`, `Range ${(range / a).toFixed(1)}x ATR`];
        push('breakout', dir, buildPlan(dir, bar, levels, a, stopO), 25 + Math.min(10, (broke.touches - 2) * 5), reasons);
      }
    }

    const loc = closeLocation(bar);
    const sgn = isLong ? 1 : -1;
    const withTrendBar = isLong ? bar.c > bar.o : bar.c < bar.o;
    const strongClose = isLong ? loc >= 0.6 : loc <= 0.4;

    // E) Pullback to a major moving average (EMA/SMA 50, 100, 200) in an aligned trend
    if (Number.isFinite(ind.ema200[i]) && (isLong ? ind.ema50[i] > ind.ema200[i] : ind.ema50[i] < ind.ema200[i]) && withTrendBar) {
      const hit = [['EMA50', 'ema50'], ['SMA50', 'sma50'], ['EMA100', 'ema100'], ['SMA100', 'sma100'], ['EMA200', 'ema200'], ['SMA200', 'sma200']]
        .filter(([, k]) => Number.isFinite(ind[k][i]) && (isLong
          ? bar.l <= ind[k][i] + 0.2 * a && bar.l >= ind[k][i] - 0.8 * a && bar.c > ind[k][i]
          : bar.h >= ind[k][i] - 0.2 * a && bar.h <= ind[k][i] + 0.8 * a && bar.c < ind[k][i]))
        .sort((x, y) => Math.abs(bar.c - ind[x[1]][i]) - Math.abs(bar.c - ind[y[1]][i]))[0];
      if (hit && strongClose) {
        const reasons = [`Pullback to ${hit[0]} (${fmt(ind[hit[1]][i])}) closed back with the trend`];
        let conf = 22;
        if (pat) { conf += pat.weight; reasons.push(pat.name); }
        push('mapull', dir, buildPlan(dir, bar, levels, a), conf, reasons);
      }
    }

    // F) Moving-average crosses (EMA9/21, SMA20/50, SMA50/200 golden or death cross)
    {
      const crosses = [['EMA9', 'ema9', 'EMA21', 'ema21'], ['SMA20', 'sma20', 'SMA50', 'sma50'], ['SMA50', 'sma50', 'SMA200', 'sma200']]
        .filter(([, f, , sl]) => Number.isFinite(ind[f][i - 1]) && Number.isFinite(ind[sl][i - 1]) && Number.isFinite(ind[f][i]) && Number.isFinite(ind[sl][i])
          && (isLong ? ind[f][i - 1] <= ind[sl][i - 1] && ind[f][i] > ind[sl][i] : ind[f][i - 1] >= ind[sl][i - 1] && ind[f][i] < ind[sl][i]));
      if (crosses.length && withTrendBar && strongClose) {
        const reasons = crosses.map(([fn, , sn]) => `${fn} crossed ${isLong ? 'above' : 'below'} ${sn}${fn === 'SMA50' ? (isLong ? ' (golden cross)' : ' (death cross)') : ''}`);
        let conf = 16 + 6 * (crosses.length - 1);
        if (pat) { conf += pat.weight; reasons.push(pat.name); }
        push('cross', dir, buildPlan(dir, bar, levels, a), conf, reasons);
      }
    }

    // G) MACD signal-line cross, with the trend (price on the right side of EMA50)
    {
      const m = ind.macd;
      if (Number.isFinite(m.hist[i]) && Number.isFinite(m.hist[i - 1]) && (isLong ? m.hist[i - 1] <= 0 && m.hist[i] > 0 : m.hist[i - 1] >= 0 && m.hist[i] < 0)
        && (isLong ? bar.c > ind.ema50[i] : bar.c < ind.ema50[i]) && withTrendBar) {
        const reasons = [`MACD crossed ${isLong ? 'above' : 'below'} its signal line`];
        let conf = 18;
        if (isLong ? m.line[i] < 0 : m.line[i] > 0) { conf += 5; reasons.push('Cross happened away from the zero line (fresh momentum turn)'); }
        if (pat) { conf += pat.weight; reasons.push(pat.name); }
        push('macd', dir, buildPlan(dir, bar, levels, a), conf, reasons);
      }
    }

    // H) Stochastic cross out of oversold / overbought
    {
      const { k, d } = ind.stoch;
      if (Number.isFinite(k[i]) && Number.isFinite(d[i]) && Number.isFinite(k[i - 1]) && Number.isFinite(d[i - 1])
        && (isLong ? k[i - 1] <= d[i - 1] && k[i] > d[i] && Math.min(k[i - 1], k[i - 2] ?? 100) < 25 : k[i - 1] >= d[i - 1] && k[i] < d[i] && Math.max(k[i - 1], k[i - 2] ?? 0) > 75)
        && withTrendBar && strongClose) {
        const reasons = [`Stochastic crossed ${isLong ? 'up from oversold' : 'down from overbought'} (%K ${k[i].toFixed(0)})`];
        let conf = 16;
        if (pat) { conf += pat.weight; reasons.push(pat.name); }
        push('stoch', dir, buildPlan(dir, bar, levels, a), conf, reasons);
      }
    }

    // I) RSI divergence on confirmed swing points
    {
      const pts = pivots.filter((p) => p.kind === (isLong ? 'L' : 'H') && p.i + PIVOT_R <= i && p.i >= i - 60);
      const p2 = pts[pts.length - 1], p1 = pts[pts.length - 2];
      if (p1 && p2 && p2.i - p1.i >= 5 && i - p2.i <= 14 && Number.isFinite(ind.rsi[p1.i]) && Number.isFinite(ind.rsi[p2.i])
        && (isLong ? p2.price < p1.price && ind.rsi[p2.i] > ind.rsi[p1.i] + 2 && ind.rsi[p1.i] < 45 && bar.c > prev.h : p2.price > p1.price && ind.rsi[p2.i] < ind.rsi[p1.i] - 2 && ind.rsi[p1.i] > 55 && bar.c < prev.l)
        && withTrendBar) {
        const reasons = [`${isLong ? 'Bullish' : 'Bearish'} RSI divergence: price made a ${isLong ? 'lower low' : 'higher high'} but RSI ${ind.rsi[p2.i].toFixed(0)} vs ${ind.rsi[p1.i].toFixed(0)}`];
        let conf = 22;
        if (pat) { conf += pat.weight; reasons.push(pat.name); }
        push('rsidiv', dir, buildPlan(dir, bar, levels, a, isLong ? Math.min(bar.l, p2.price) - 0.25 * a : Math.max(bar.h, p2.price) + 0.25 * a), conf, reasons);
      }
    }

    // J) VWAP reclaim / loss (only where the market reports volume)
    {
      const v = ind.vwap;
      if (Number.isFinite(v[i]) && Number.isFinite(v[i - 1]) && (isLong ? prev.c < v[i - 1] && bar.c > v[i] : prev.c > v[i - 1] && bar.c < v[i]) && withTrendBar && strongClose) {
        const reasons = [`Closed ${isLong ? 'back above' : 'back below'} session VWAP (${fmt(v[i])})`];
        let conf = 18;
        if (pat) { conf += pat.weight; reasons.push(pat.name); }
        push('vwap', dir, buildPlan(dir, bar, levels, a), conf, reasons);
      }
    }

    // K) Supertrend flip
    if (ind.st.dir[i] === sgn && ind.st.dir[i - 1] === -sgn && withTrendBar) {
      push('supertrend', dir, buildPlan(dir, bar, levels, a), 20, [`Supertrend flipped ${isLong ? 'up' : 'down'}`]);
    }

    // L) 20-bar channel (Donchian) breakout
    if (Number.isFinite(ind.don.hi[i]) && range >= 0.8 * a && (isLong ? bar.c > ind.don.hi[i] && prev.c <= ind.don.hi[i - 1] && loc >= 0.7 : bar.c < ind.don.lo[i] && prev.c >= ind.don.lo[i - 1] && loc <= 0.3)) {
      push('donchian', dir, buildPlan(dir, bar, levels, a), 20, [`Closed beyond the 20-bar ${isLong ? 'high' : 'low'}`, `Range ${(range / a).toFixed(1)}x ATR`]);
    }

    // M) Inside bar breakout
    {
      const m = c[i - 2];
      if (m && prev.h < m.h && prev.l > m.l && (isLong ? bar.c > m.h && loc >= 0.7 : bar.c < m.l && loc <= 0.3)) {
        push('inside', dir, buildPlan(dir, bar, levels, a, isLong ? m.l - 0.25 * a : m.h + 0.25 * a), 15, ['Inside bar broke out of the mother bar']);
      }
    }

    // O) Fibonacci retracement pullback: price retraces 38.2 / 50 / 61.8% of the latest swing leg and turns back with it
    {
      const zz = zigzag(pivots, i, 120);
      const m = zz.length;
      if (m >= 2) {
        const end = zz[m - 1], start = zz[m - 2];
        if (end.kind === (isLong ? 'H' : 'L') && start.kind === (isLong ? 'L' : 'H') && i - end.i <= 30) {
          const leg = sgn * (end.price - start.price);
          if (leg >= 2.5 * a && withTrendBar && strongClose) {
            const hit = [[0.382, '38.2%'], [0.5, '50%'], [0.618, '61.8%']].map(([r, name]) => ({ r, name, lvl: end.price - sgn * r * leg }))
              .filter((f) => (isLong ? bar.l <= f.lvl + 0.2 * a && bar.l >= f.lvl - 0.6 * a && bar.c > f.lvl : bar.h >= f.lvl - 0.2 * a && bar.h <= f.lvl + 0.6 * a && bar.c < f.lvl)
                && (isLong ? bar.l > start.price : bar.h < start.price))
              .sort((x, y) => Math.abs(bar.c - x.lvl) - Math.abs(bar.c - y.lvl))[0];
            if (hit) {
              const reasons = [`Pulled back to the ${hit.name} Fibonacci level (${fmt(hit.lvl)}) of the ${fmt(start.price)} to ${fmt(end.price)} leg`];
              let conf = 20 + (hit.r === 0.618 ? 6 : hit.r === 0.5 ? 3 : 0);
              if (pat) { conf += pat.weight; reasons.push(pat.name); }
              push('fib', dir, buildPlan(dir, bar, levels, a, undefined, end.price), conf, reasons);
            }
          }
        }
      }
    }

    // P) Volume surge breakout: heavy volume, wide candle, close beyond the last 10 bars' extreme
    {
      const vr = ind.volRatio[i];
      if (Number.isFinite(vr) && vr >= 2 && range >= 1.0 * a && strongClose && withTrendBar) {
        let ext = isLong ? -Infinity : Infinity;
        for (let j = i - 10; j < i; j++) ext = isLong ? Math.max(ext, c[j].h) : Math.min(ext, c[j].l);
        if (isLong ? bar.c > ext : bar.c < ext) {
          push('volume', dir, buildPlan(dir, bar, levels, a), 22 + (vr >= 3 ? 6 : 0), [`Volume ${vr.toFixed(1)}x the 20-bar average on a wide candle`, `Closed beyond the 10-bar ${isLong ? 'high' : 'low'}`]);
        }
      }
    }

    // N) Candlestick reversal after a stretch (multi-candle patterns when price is far from EMA20)
    {
      const strong = pats.filter((p) => p.dir === dir && p.weight >= 10 && p.name !== 'Hammer / bullish pin bar' && p.name !== 'Shooting star / bearish pin bar').sort((x, y) => y.weight - x.weight)[0];
      const stretch = isLong ? (ind.ema20[i] - bar.c) / a : (bar.c - ind.ema20[i]) / a;
      if (strong && stretch >= 1.5) {
        push('reversal', dir, buildPlan(dir, bar, levels, a), 18 + strong.weight, [strong.name, `Price stretched ${stretch.toFixed(1)}x ATR from EMA20`]);
      }
    }
  }

  // Chart patterns from confirmed swing points (neckline / boundary must be broken by a close on this candle)
  {
    const z = zigzag(pivots, i);
    const n = z.length;
    const tryDir = (dir, kind) => {
      const isLong = dir === 'long';
      const loc = closeLocation(bar);
      if (isLong ? loc < 0.6 : loc > 0.4) return;
      // Head and shoulders (kind 'H' = bearish top) / inverse (kind 'L'): five alternating points ending on the right shoulder
      for (let k = n - 1; k >= Math.max(4, n - 3); k--) {
        const [ls, na, hd, nb, rs] = [z[k - 4], z[k - 3], z[k - 2], z[k - 1], z[k]];
        if (!rs || rs.kind !== kind || ls.kind !== kind) continue;
        const sgn = kind === 'H' ? 1 : -1;
        const height = sgn * (hd.price - (na.price + nb.price) / 2);
        if (!(sgn * (hd.price - ls.price) > 0 && sgn * (hd.price - rs.price) > 0)) continue;
        if (!(height > 2 * a) || Math.abs(ls.price - rs.price) > 0.4 * height) continue;
        if (i - rs.i > 25) continue;
        const neck = (x) => na.price + ((nb.price - na.price) * (x - na.i)) / (nb.i - na.i);
        const broke = isLong ? bar.c > neck(i) && prev.c <= neck(i - 1) : bar.c < neck(i) && prev.c >= neck(i - 1);
        if (!broke || (kind === 'H') === isLong) continue;
        const stop = isLong ? rs.price - 0.25 * a : rs.price + 0.25 * a;
        push('hs', dir, buildPlan(dir, bar, levels, a, stop, neck(i) + (isLong ? height : -height)), 30, [`${isLong ? 'Inverse head and shoulders' : 'Head and shoulders'}: neckline broken (${fmt(neck(i))})`, `Pattern height ${(height / a).toFixed(1)}x ATR`]);
        break;
      }
      // Double top (kind 'H') / bottom (kind 'L'): peak, trough, peak at about the same price
      if (n >= 3) {
        const [p1, mid, p2] = [z[n - 3], z[n - 2], z[n - 1]];
        if (p2.kind === kind && p1.kind === kind && Math.abs(p1.price - p2.price) <= 0.5 * a && i - p2.i <= 25 && (kind === 'H') !== isLong) {
          const sgn = kind === 'H' ? 1 : -1;
          const height = sgn * ((p1.price + p2.price) / 2 - mid.price);
          const neck = mid.price;
          const broke = isLong ? bar.c > neck && prev.c <= neck : bar.c < neck && prev.c >= neck;
          if (height > 1.5 * a && broke) {
            const stop = isLong ? p2.price - 0.25 * a : p2.price + 0.25 * a;
            push('double', dir, buildPlan(dir, bar, levels, a, stop, neck + (isLong ? height : -height)), 28, [`${isLong ? 'Double bottom' : 'Double top'}: broke ${fmt(neck)} (${fmt(p1.price)} / ${fmt(p2.price)})`]);
          }
        }
      }
    };
    tryDir('short', 'H'); tryDir('long', 'L');

    // Ascending / descending triangle: flat boundary tested twice, opposite side squeezing toward it
    const highs = z.filter((p) => p.kind === 'H').slice(-2), lows = z.filter((p) => p.kind === 'L').slice(-2);
    if (highs.length === 2 && lows.length === 2 && i - Math.max(highs[1].i, lows[1].i) <= 25 && i - Math.min(highs[0].i, lows[0].i) <= 120) {
      const loc = closeLocation(bar);
      const flatTop = Math.abs(highs[0].price - highs[1].price) <= 0.4 * a && lows[1].price > lows[0].price + 0.3 * a;
      const flatBot = Math.abs(lows[0].price - lows[1].price) <= 0.4 * a && highs[1].price < highs[0].price - 0.3 * a;
      if (flatTop) {
        const lvl = (highs[0].price + highs[1].price) / 2;
        if (bar.c > lvl && prev.c <= lvl && loc >= 0.6) push('triangle', 'long', buildPlan('long', bar, levels, a, lows[1].price - 0.25 * a, lvl + (lvl - lows[0].price)), 26, [`Ascending triangle: broke flat resistance ${fmt(lvl)} with rising lows`]);
      }
      if (flatBot) {
        const lvl = (lows[0].price + lows[1].price) / 2;
        if (bar.c < lvl && prev.c >= lvl && loc <= 0.4) push('triangle', 'short', buildPlan('short', bar, levels, a, highs[1].price + 0.25 * a, lvl - (highs[0].price - lvl)), 26, [`Descending triangle: broke flat support ${fmt(lvl)} with falling highs`]);
      }
    }
  }
  return out;
}

export function makeCtx(c, ind, pivots) {
  ind.closeAt = c.map((b) => b.c);
  return { c, ind, pivots };
}
