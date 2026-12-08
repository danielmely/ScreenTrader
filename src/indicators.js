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

export function computeIndicators(candles) {
  const closes = candles.map((b) => b.c);
  const bb = bollinger(closes, 20, 2);
  return {
    ema20: ema(closes, 20),
    ema50: ema(closes, 50),
    ema200: ema(closes, 200),
    bbU: bb.up,
    bbL: bb.lo,
    bbM: bb.mid,
    atr: atr(candles, 14),
    rsi: rsi(closes, 14),
  };
}
