// Live feed from the user's own TradingView charts (via the ScreenTraderFeed.pine indicator + alert webhook).
// Closed candles sent by TradingView are merged over the data provider's candles, and the indicator snapshot
// (ADX / DI) is used as extra confluence.
import { normalizeTvSymbol, normalizeTvInterval, TIMEFRAMES } from './markets.js';
import { load, save } from './store.js';
import { setFollow } from './follow.js';

const KEEP = 600;
const feed = load('tv-feed.json', {}); // "SYMBOL|tf" -> { bars: [...], snap: {...}, at }
let dirty = false;
setInterval(() => { if (dirty) { save('tv-feed.json', feed); dirty = false; } }, 60000).unref();

const num = (x) => (x === null || x === undefined || x === '' ? null : Number.isFinite(Number(x)) ? Number(x) : null);

export function addBar(body) {
  const symbol = normalizeTvSymbol(body.symbol);
  const tf = normalizeTvInterval(body.tf);
  if (!symbol || !tf) return { ok: false, reason: `unrecognized ${!symbol ? 'symbol ' + String(body.symbol).slice(0, 30) : 'timeframe ' + String(body.tf).slice(0, 10)}` };
  const bar = { t: num(body.t), o: num(body.o), h: num(body.h), l: num(body.l), c: num(body.c), v: num(body.v) || 0 };
  if ([bar.t, bar.o, bar.h, bar.l, bar.c].some((x) => x === null) || bar.h < bar.l) return { ok: false, reason: 'bad candle' };
  const key = `${symbol}|${tf}`;
  const f = (feed[key] ||= { bars: [], snap: null, at: 0 });
  const i = f.bars.findIndex((b) => b.t === bar.t);
  if (i >= 0) f.bars[i] = bar; else { f.bars.push(bar); f.bars.sort((a, b) => a.t - b.t); }
  if (f.bars.length > KEEP) f.bars = f.bars.slice(-KEEP);
  f.snap = { barT: bar.t, adx: num(body.adx), diPlus: num(body.diPlus), diMinus: num(body.diMinus), rsi: num(body.rsi), atr: num(body.atr), ema20: num(body.ema20), ema50: num(body.ema50) };
  f.at = Date.now();
  dirty = true;
  setFollow({ symbol, tf, source: 'feed' });
  return { ok: true, symbol, tf };
}

// Put TradingView's closed candles on top of the provider's candles for this chart.
export function mergeFeed(symbol, tfKey, candles) {
  const f = feed[`${symbol}|${tfKey}`];
  if (!f || !f.bars.length || !candles.length) return candles;
  const sec = TIMEFRAMES[tfKey].sec;
  const now = Math.floor(Date.now() / 1000);
  const out = candles.slice();
  for (const b of f.bars) {
    if (b.t + sec > now + 5) continue; // only closed candles
    const last = out[out.length - 1];
    if (b.t === last.t) out[out.length - 1] = b;
    else if (b.t >= last.t + sec) out.push(b);
    else { const k = out.findIndex((x) => x.t === b.t); if (k >= 0) out[k] = b; }
  }
  return out;
}

// Indicator snapshot from the user's chart, only if recent (within 3 candles).
export function snapshot(symbol, tfKey) {
  const f = feed[`${symbol}|${tfKey}`];
  if (!f?.snap) return null;
  const sec = TIMEFRAMES[tfKey].sec;
  return Date.now() - f.at <= 3 * sec * 1000 ? f.snap : null;
}

export function feedStatus() {
  return Object.entries(feed).map(([key, f]) => {
    const [symbol, tf] = key.split('|');
    return { symbol, tf, bars: f.bars.length, lastBar: f.bars.length ? f.bars[f.bars.length - 1].t * 1000 : null, at: f.at };
  }).sort((a, b) => b.at - a.at);
}
