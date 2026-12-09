// Indicator math. All series are arrays aligned with the candle array (NaN where not yet defined).

export function sma(vals, n) {
  const out = new Array(vals.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < vals.length; i++) {
    sum += vals[i];
    if (i >= n) sum -= vals[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

export function ema(vals, n) {
  const out = new Array(vals.length).fill(NaN);
  if (vals.length < n) return out;
  const k = 2 / (n + 1);
  let seed = 0;
  for (let i = 0; i < n; i++) seed += vals[i];
  out[n - 1] = seed / n;
  for (let i = n; i < vals.length; i++) out[i] = vals[i] * k + out[i - 1] * (1 - k);
  return out;
}

export function bollinger(vals, n = 20, mult = 2) {
  const mid = sma(vals, n);
  const up = new Array(vals.length).fill(NaN);
  const lo = new Array(vals.length).fill(NaN);
  for (let i = n - 1; i < vals.length; i++) {
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += (vals[j] - mid[i]) ** 2;
    const sd = Math.sqrt(s / n);
    up[i] = mid[i] + mult * sd;
    lo[i] = mid[i] - mult * sd;
  }
  return { mid, up, lo };
}

export function atr(candles, n = 14) {
  const out = new Array(candles.length).fill(NaN);
  if (candles.length <= n) return out;
  const tr = candles.map((b, i) => (i === 0 ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - candles[i - 1].c), Math.abs(b.l - candles[i - 1].c))));
  let s = 0;
  for (let i = 1; i <= n; i++) s += tr[i];
  out[n] = s / n;
  for (let i = n + 1; i < candles.length; i++) out[i] = (out[i - 1] * (n - 1) + tr[i]) / n;
  return out;
}

export function rsi(vals, n = 14) {
  const out = new Array(vals.length).fill(NaN);
  if (vals.length <= n) return out;
  let g = 0, l = 0;
  for (let i = 1; i <= n; i++) {
    const d = vals[i] - vals[i - 1];
    if (d >= 0) g += d; else l -= d;
  }
  g /= n; l /= n;
  out[n] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  for (let i = n + 1; i < vals.length; i++) {
    const d = vals[i] - vals[i - 1];
    g = (g * (n - 1) + (d > 0 ? d : 0)) / n;
    l = (l * (n - 1) + (d < 0 ? -d : 0)) / n;
    out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}

// Swing pivots. A pivot at index p is only *known* at index p + R (no look-ahead).
export const PIVOT_L = 4;
export const PIVOT_R = 4;

export function findPivots(candles, L = PIVOT_L, R = PIVOT_R) {
  const piv = [];
  for (let p = L; p < candles.length - R; p++) {
    let isHigh = true, isLow = true;
    for (let j = p - L; j <= p + R; j++) {
      if (j === p) continue;
      if (candles[j].h > candles[p].h) isHigh = false;
      if (candles[j].l < candles[p].l) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) piv.push({ i: p, price: candles[p].h, kind: 'H' });
    if (isLow) piv.push({ i: p, price: candles[p].l, kind: 'L' });
  }
  return piv;
}

// Key levels known at bar i: clusters of confirmed pivots (highs and lows both count, support flips to resistance).
export function levelsAt(pivots, i, a, lookback = 400) {
  const pts = [];
  for (const p of pivots) {
    if (p.i + PIVOT_R > i) break; // pivots are sorted by index
    if (p.i >= i - lookback) pts.push(p.price);
  }
  if (!pts.length || !(a > 0)) return [];
  pts.sort((x, y) => x - y);
  const tol = 0.5 * a;
  const levels = [];
  let group = [pts[0]];
  const flush = () => {
    if (group.length >= 2) levels.push({ price: group.reduce((s, v) => s + v, 0) / group.length, touches: group.length });
  };
  for (let k = 1; k < pts.length; k++) {
    if (pts[k] - group[group.length - 1] <= tol) group.push(pts[k]);
    else { flush(); group = [pts[k]]; }
  }
  flush();
  return levels;
}

export function macd(vals, fast = 12, slow = 26, sig = 9) {
  const ef = ema(vals, fast), es = ema(vals, slow);
  const line = vals.map((_, i) => (Number.isFinite(ef[i]) && Number.isFinite(es[i]) ? ef[i] - es[i] : NaN));
  const sigOut = new Array(vals.length).fill(NaN);
  const first = line.findIndex(Number.isFinite);
  if (first >= 0) {
    const e = ema(line.slice(first), sig);
    e.forEach((v, k) => { sigOut[first + k] = v; });
  }
  const hist = line.map((v, i) => (Number.isFinite(v) && Number.isFinite(sigOut[i]) ? v - sigOut[i] : NaN));
  return { line, sig: sigOut, hist };
}

export function stochastic(candles, n = 14, smoothK = 3, smoothD = 3) {
  const raw = candles.map((b, i) => {
    if (i < n - 1) return NaN;
    let hi = -Infinity, lo = Infinity;
    for (let j = i - n + 1; j <= i; j++) { hi = Math.max(hi, candles[j].h); lo = Math.min(lo, candles[j].l); }
    return hi > lo ? (100 * (b.c - lo)) / (hi - lo) : 50;
  });
  const smooth = (arr, m) => arr.map((_, i) => {
    if (i < m - 1) return NaN;
    let sum = 0;
    for (let j = i - m + 1; j <= i; j++) { if (!Number.isFinite(arr[j])) return NaN; sum += arr[j]; }
    return sum / m;
  });
  const k = smooth(raw, smoothK);
  return { k, d: smooth(k, smoothD) };
}

// Supertrend: dir[i] = 1 (uptrend) or -1 (downtrend). Uses only data up to bar i.
export function supertrend(candles, atrArr, mult = 3) {
  const n = candles.length;
  const dir = new Array(n).fill(0), line = new Array(n).fill(NaN);
  let fu = NaN, fl = NaN;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(atrArr[i])) continue;
    const hl2 = (candles[i].h + candles[i].l) / 2;
    const bu = hl2 + mult * atrArr[i], bl = hl2 - mult * atrArr[i];
    const pc = i > 0 ? candles[i - 1].c : candles[i].c;
    fu = !Number.isFinite(fu) || bu < fu || pc > fu ? bu : fu;
    fl = !Number.isFinite(fl) || bl > fl || pc < fl ? bl : fl;
    const prevDir = dir[i - 1] || 1;
    let d = prevDir;
    if (prevDir === 1 && candles[i].c < fl) d = -1;
    else if (prevDir === -1 && candles[i].c > fu) d = 1;
    dir[i] = d;
    line[i] = d === 1 ? fl : fu;
  }
  return { dir, line };
}

// Highest high / lowest low of the PREVIOUS n bars (excludes the current bar, so a close beyond it is a breakout).
export function donchian(candles, n = 20) {
  const hi = new Array(candles.length).fill(NaN), lo = new Array(candles.length).fill(NaN);
  for (let i = n; i < candles.length; i++) {
    let h = -Infinity, l = Infinity;
    for (let j = i - n; j < i; j++) { h = Math.max(h, candles[j].h); l = Math.min(l, candles[j].l); }
    hi[i] = h; lo[i] = l;
  }
  return { hi, lo };
}

// Session VWAP, reset daily at 18:00 New York time (23:00 UTC, no daylight-saving adjustment). NaN when the market reports no volume.
export function vwap(candles) {
  const out = new Array(candles.length).fill(NaN);
  let key = null, pv = 0, vol = 0;
  candles.forEach((b, i) => {
    const k = Math.floor((b.t - 23 * 3600) / 86400);
    if (k !== key) { key = k; pv = 0; vol = 0; }
    const v = b.v || 0;
    pv += ((b.h + b.l + b.c) / 3) * v;
    vol += v;
    if (vol > 0) out[i] = pv / vol;
  });
  return out;
}

// Volume relative to the average of the PREVIOUS n bars. NaN when the market reports no volume.
export function volumeRatio(candles, n = 20) {
  const out = new Array(candles.length).fill(NaN);
  for (let i = n; i < candles.length; i++) {
    let sum = 0;
    for (let j = i - n; j < i; j++) sum += candles[j].v || 0;
    const avg = sum / n;
    if (avg > 0 && candles[i].v > 0) out[i] = candles[i].v / avg;
  }
  return out;
}

export function computeIndicators(candles) {
  const closes = candles.map((b) => b.c);
  const bb = bollinger(closes, 20, 2);
  const at = atr(candles, 14);
  return {
    ema9: ema(closes, 9),
    ema20: ema(closes, 20),
    ema21: ema(closes, 21),
    ema50: ema(closes, 50),
    ema100: ema(closes, 100),
    ema200: ema(closes, 200),
    sma10: sma(closes, 10),
    sma20: sma(closes, 20),
    sma50: sma(closes, 50),
    sma100: sma(closes, 100),
    sma200: sma(closes, 200),
    bbU: bb.up,
    bbL: bb.lo,
    bbM: bb.mid,
    atr: at,
    rsi: rsi(closes, 14),
    macd: macd(closes),
    stoch: stochastic(candles),
    st: supertrend(candles, at, 3),
    don: donchian(candles, 20),
    vwap: vwap(candles),
    volRatio: volumeRatio(candles, 20),
  };
}
