// Walk-forward backtest over the candles we already have. No look-ahead: setups at bar i only use data up to i.
// For every setup it measures two ways of trading it:
//   without = enter at the close of the setup candle
//   with    = wait for the signal candle, enter at its close only if it printed correctly
// So the app can show whether the signal candle actually improves the result for each setup type.

import { detect, signalPrinted } from './setups.js';

const MAX_BARS = 40; // how long a trade may run before it is closed at market
const COOLDOWN = 3; // skip repeats of the same setup within this many bars

function simulate(c, dir, entry, stop, target, start) {
  const risk = Math.abs(entry - stop);
  if (!(risk > 0)) return null;
  const s = dir === 'long' ? 1 : -1;
  const end = Math.min(c.length - 1, start + MAX_BARS - 1);
  for (let j = start; j <= end; j++) {
    const b = c[j];
    const hitStop = s === 1 ? b.l <= stop : b.h >= stop;
    const hitTarget = s === 1 ? b.h >= target : b.l <= target;
    if (hitStop) return -1; // if both hit inside one candle, assume the stop came first
    if (hitTarget) return Math.abs(target - entry) / risk;
  }
  if (end - start + 1 < MAX_BARS) return null; // ran out of data, trade unresolved
  return ((c[end].c - entry) * s) / risk;
}

const blank = () => ({ n: 0, wins: 0, sumR: 0 });
const add = (b, r) => { b.n++; if (r > 0) b.wins++; b.sumR += r; };
const finish = (b) => ({ n: b.n, winRate: b.n ? b.wins / b.n : null, avgR: b.n ? b.sumR / b.n : null, sumR: b.sumR });

export function backtest(ctx) {
  const { c } = ctx;
  const per = {};
  const last = {};
  for (let i = 60; i < c.length - 2; i++) {
    for (const s of detect(ctx, i)) {
      const key = `${s.type}|${s.dir}`;
      if (last[key] !== undefined && i - last[key] < COOLDOWN) continue;
      last[key] = i;
      const t = (per[s.type] ||= { setups: 0, signals: 0, without: blank(), with: blank() });
      t.setups++;

      const r0 = simulate(c, s.dir, s.entry, s.stop, s.target, i + 1);
      if (r0 !== null) add(t.without, r0);

      const next = c[i + 1];
      if (signalPrinted(s, next)) {
        t.signals++;
        const entry = next.c;
        const sign = s.dir === 'long' ? 1 : -1;
        const risk = (entry - s.stop) * sign;
        const reward = (s.target - entry) * sign;
        if (risk > 0 && reward / risk >= 1.0) {
          const r1 = simulate(c, s.dir, entry, s.stop, s.target, i + 2);
          if (r1 !== null) add(t.with, r1);
        }
      }
    }
  }
  const out = {};
  for (const [type, t] of Object.entries(per)) {
    out[type] = { setups: t.setups, signalRate: t.setups ? t.signals / t.setups : 0, without: finish(t.without), with: finish(t.with) };
  }
  return out;
}
