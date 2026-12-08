// Setup detection. A "setup" is evaluated on a CLOSED candle (the setup candle, index i).
// The "signal candle" is the NEXT candle (i+1): the setup only counts as confirmed if it closes the right way.

import { levelsAt } from './indicators.js';
import { patternsAt, closeLocation } from './patterns.js';

const fmt = (x) => (Math.abs(x) >= 100 ? x.toFixed(2) : Math.abs(x) >= 10 ? x.toFixed(3) : x.toFixed(5));

export const SETUP_LABELS = {
  level: 'Key-level rejection',
  pullback: 'Trend pullback to EMA',
  band: 'Bollinger band reversion',
  breakout: 'Level breakout',
};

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

function buildPlan(dir, bar, levels, a, stopOverride) {
  const s = dir === 'long' ? 1 : -1;
  const entry = bar.c;
  let stop = stopOverride ?? (dir === 'long' ? bar.l - 0.25 * a : bar.h + 0.25 * a);
  let risk = Math.abs(entry - stop);
  if (risk < 0.6 * a) { stop = entry - s * 0.6 * a; risk = 0.6 * a; }
  if (risk > 3 * a) return null;
  const ahead = levels
    .filter((L) => (dir === 'long' ? L.price > entry : L.price < entry))
    .sort((x, y) => Math.abs(x.price - entry) - Math.abs(y.price - entry));
  if (ahead.length && Math.abs(ahead[0].price - entry) < 1.5 * risk) return null; // a level is in the way
  const far = ahead.find((L) => Math.abs(L.price - entry) <= 3 * risk);
  const target = far ? far.price - s * 0.1 * a : entry + s * 2 * risk;
  const rr = Math.abs(target - entry) / risk;
  if (rr < 1.5) return null;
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
    const confluence = Math.min(100, Math.round(conf + tp.pts));
    out.push({
      type, label: SETUP_LABELS[type], dir, barIndex: i, barTime: bar.t,
      ...plan, atr: a, confluence, reasons: [...reasons, ...tp.reasons],
      trigger: dir === 'long' ? bar.h : bar.l, ...extra,
    });
  };

  for (const dir of ['long', 'short']) {
    const isLong = dir === 'long';
    const pat = pats.find((p) => p.dir === dir);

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
  }
  return out;
}

export function makeCtx(c, ind, pivots) {
  ind.closeAt = c.map((b) => b.c);
  return { c, ind, pivots };
}
