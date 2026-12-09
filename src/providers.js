// Candle data providers. Every provider returns CLOSED candles only, oldest first:
//   [{ t: openTimeSec, o, h, l, c, v }]
// "yahoo" pulls real data (unofficial endpoint, no key). "demo" generates deterministic synthetic data for testing.

import { TIMEFRAMES } from './markets.js';
import { mergeFeed } from './feed.js';

const PROVIDER = (process.env.DATA_PROVIDER || 'yahoo').toLowerCase();
export const providerName = () => PROVIDER;

const cache = new Map(); // key -> { at, candles }

function ttlFor(tfKey) {
  const sec = TIMEFRAMES[tfKey].sec;
  return Math.min(600, Math.max(60, Math.floor(sec / 5))) * 1000;
}

export async function getCandles(symbol, tfKey, { force = false, long = false } = {}) {
  const tf = TIMEFRAMES[tfKey];
  if (!tf) throw new Error(`Unknown timeframe ${tfKey}`);
  const key = `${PROVIDER}|${symbol}|${tfKey}${long ? '|long' : ''}`;
  const hit = cache.get(key);
  if (!force && hit && Date.now() - hit.at < (long ? 3600000 : ttlFor(tfKey))) return mergeFeed(symbol, tfKey, hit.candles);
  const candles = PROVIDER === 'demo' ? demoCandles(symbol, tfKey) : await yahooCandles(symbol, tfKey, long);
  cache.set(key, { at: Date.now(), candles });
  return mergeFeed(symbol, tfKey, candles);
}

// ---------- Yahoo ----------

// Longest history Yahoo allows per interval (used by the backtest only; live scans keep the shorter ranges).
const LONG_RANGE = { '5m': '60d', '15m': '60d', '30m': '60d', '1h': '365d', '4h': '365d' };
async function yahooCandles(symbol, tfKey, long = false) {
  const tf = TIMEFRAMES[tfKey];
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${tf.yahoo}&range=${long ? (LONG_RANGE[tfKey] || tf.range) : tf.range}&includePrePost=true`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ScreenTrader/0.1)', Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Yahoo ${symbol} ${tfKey}: HTTP ${res.status}`);
  const j = await res.json();
  const r = j?.chart?.result?.[0];
  if (!r) throw new Error(`Yahoo ${symbol} ${tfKey}: ${j?.chart?.error?.description || 'no data'}`);
  const ts = r.timestamp || [];
  const q = r.indicators?.quote?.[0] || {};
  const srcSec = tf.resample ? 3600 : tf.sec;
  const now = Math.floor(Date.now() / 1000);
  let out = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    if (o == null || h == null || l == null || c == null) continue;
    if (ts[i] + srcSec > now) continue; // still forming
    out.push({ t: ts[i], o, h, l, c, v: q.volume?.[i] || 0 });
  }
  if (tf.resample) out = resample(out, tf.sec, now);
  if (out.length < 80) throw new Error(`Yahoo ${symbol} ${tfKey}: only ${out.length} candles`);
  return out;
}

function resample(bars, sec, now) {
  const out = [];
  let cur = null;
  for (const b of bars) {
    const bucket = Math.floor(b.t / sec) * sec;
    if (!cur || cur.t !== bucket) {
      if (cur) out.push(cur);
      cur = { t: bucket, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v };
    } else {
      cur.h = Math.max(cur.h, b.h);
      cur.l = Math.min(cur.l, b.l);
      cur.c = b.c;
      cur.v += b.v;
    }
  }
  if (cur) out.push(cur);
  return out.filter((b) => b.t + sec <= now);
}

// ---------- Demo (synthetic, deterministic) ----------

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function demoCandles(symbol, tfKey) {
  const sec = TIMEFRAMES[tfKey].sec;
  const seed = hash(symbol + tfKey);
  const rnd = mulberry32(seed);
  const gauss = () => { let u = 0; while (u === 0) u = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); };
  const T0 = 1767225600; // 2026-01-01
  const now = Math.floor(Date.now() / 1000);
  const total = Math.floor((now - T0) / sec) - 1;
  const keep = 1800;
  const startK = Math.max(0, total - keep);
  const base = 50 + (seed % 5000) / 10; // 50..550 starting price scale
  let price = base * (symbol.includes('=X') ? 0.02 : 1);
  let drift = 0, vol = price * 0.0012;
  const out = [];
  // burn-in from startK-600 so the visible window is stable between calls
  for (let k = Math.max(0, startK - 600); k <= total; k++) {
    if (k % 60 === 0) drift = gauss() * vol * 0.12;
    if (k % 90 === 0) vol = price * (0.0006 + rnd() * 0.0016);
    const o = price;
    const c = o + drift + gauss() * vol;
    const h = Math.max(o, c) + Math.abs(gauss()) * vol * 0.5;
    const l = Math.min(o, c) - Math.abs(gauss()) * vol * 0.5;
    price = c;
    if (k >= startK) out.push({ t: T0 + k * sec, o, h, l, c, v: 1000 });
  }
  return out;
}
