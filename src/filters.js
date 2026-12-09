// Shared "congruency" filters: what was true when a signal candle printed. Used by the filter finder, the paper account and the backtest.
import { TIMEFRAMES } from './markets.js';
import { getCandles } from './providers.js';
import { computeIndicators, findPivots } from './indicators.js';
import { makeCtx, detect } from './setups.js';

export const HTF = { '5m': '1h', '15m': '1h', '30m': '4h', '1h': '4h' };
export const FILTERS = [
  ['trend', 'Trend: price above EMA50 above EMA200 (for shorts, the reverse)'],
  ['super', 'Supertrend points the same way'],
  ['htf', 'Higher timeframe supertrend agrees'],
  ['vwap', 'Price on the right side of VWAP'],
  ['rsi', 'RSI has room (45-70 long, 30-55 short)'],
  ['vol', 'Volume at least the set multiple of its 20-bar average'],
  ['conf', 'Confluence score at least the set value'],
  ['rr', 'Reward:risk at least the set value'],
  ['session', 'US regular session (9:30-16:00 ET)'],
];
export const DEFAULT_TH = { vol: 1.2, conf: 65, rr: 2.5 };
export const cleanTh = (t = {}) => ({ vol: Math.min(10, Math.max(0, Number(t.vol) || DEFAULT_TH.vol)), conf: Math.min(100, Math.max(0, Number(t.conf) || DEFAULT_TH.conf)), rr: Math.min(10, Math.max(1, Number(t.rr) || DEFAULT_TH.rr)) });
export const cleanKeys = (a) => (Array.isArray(a) ? a.filter((k) => FILTERS.some(([x]) => x === k)) : []);

const etHM = (sec) => { const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hour12: false, weekday: 'short' }).formatToParts(new Date(sec * 1000)); const g = (t) => p.find((x) => x.type === t)?.value; return { h: Number(g('hour')) % 24, m: Number(g('minute')), wd: g('weekday') }; };

// i = index of the signal candle in c. h = { c, ind } of the higher timeframe with hp = last closed bar index at signal time (or null).
export function rawFeatures({ c, ind, i, long, tfSec, h, hp, confluence, rr }) {
  const sign = long ? 1 : -1, px = c[i].c, rs = ind.rsi[i], hm = etHM(c[i].t + tfSec), mins = hm.h * 60 + hm.m;
  return {
    trend: long ? px > ind.ema50[i] && ind.ema50[i] > ind.ema200[i] : px < ind.ema50[i] && ind.ema50[i] < ind.ema200[i],
    super: ind.st.dir[i] === sign,
    htf: !!(h && hp >= 0 && h.ind.st.dir[hp] === sign),
    vwap: Number.isFinite(ind.vwap[i]) && (long ? px > ind.vwap[i] : px < ind.vwap[i]),
    rsi: long ? rs >= 45 && rs <= 70 : rs >= 30 && rs <= 55,
    vol: Number.isFinite(ind.volRatio[i]) ? ind.volRatio[i] : 0, conf: confluence, rr,
    session: !['Sat', 'Sun'].includes(hm.wd) && mins > 9 * 60 + 30 && mins <= 16 * 60,
  };
}
export const flagsOf = (raw, th = DEFAULT_TH) => ({ ...raw, vol: raw.vol >= th.vol, conf: raw.conf >= th.conf, rr: raw.rr >= th.rr });
export const failed = (raw, keys, th) => { const f = flagsOf(raw, th); return keys.filter((k) => !f[k]); };

// Live version for one current setup (the paper bot calls this). Returns null when the data needed is missing.
export async function liveRaw(s) {
  const tf = TIMEFRAMES[s.tf]; if (!tf) return null;
  const c = await getCandles(s.symbol, s.tf);
  let i = -1; for (let k = c.length - 1; k >= Math.max(0, c.length - 6); k--) if (c[k].t === s.barTime + tf.sec) { i = k; break; }
  if (i < 61) return null;
  const ind = computeIndicators(c), ctx = makeCtx(c, ind, findPivots(c));
  const raw0 = detect(ctx, i - 1).find((x) => x.type === s.type && x.dir === s.dir);
  let h = null, hp = -1;
  const hk = HTF[s.tf];
  if (hk) { try { const hc = await getCandles(s.symbol, hk); h = { c: hc, ind: computeIndicators(hc) }; const hs = TIMEFRAMES[hk].sec; for (let k = hc.length - 1; k >= 0; k--) if (hc[k].t + hs <= c[i].t + tf.sec) { hp = k; break; } } catch {} }
  return rawFeatures({ c, ind, i, long: s.dir === 'long', tfSec: tf.sec, h, hp, confluence: raw0 ? raw0.confluence : s.confluence, rr: s.rr });
}
