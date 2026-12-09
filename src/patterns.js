// Candlestick patterns evaluated on the candle at index i (uses i and i-1 only).

export function closeLocation(b) {
  const r = b.h - b.l;
  return r > 0 ? (b.c - b.l) / r : 0.5;
}

export function patternsAt(c, i) {
  const out = [];
  if (i < 1) return out;
  const b = c[i], p = c[i - 1];
  const range = b.h - b.l;
  if (!(range > 0)) return out;
  const body = Math.abs(b.c - b.o);
  const bodyP = Math.abs(p.c - p.o);
  const upper = b.h - Math.max(b.o, b.c);
  const lower = Math.min(b.o, b.c) - b.l;

  if (p.c < p.o && b.c > b.o && b.o <= p.c && b.c >= p.o && body > bodyP) out.push({ name: 'Bullish engulfing', dir: 'long', weight: 15 });
  if (p.c > p.o && b.c < b.o && b.o >= p.c && b.c <= p.o && body > bodyP) out.push({ name: 'Bearish engulfing', dir: 'short', weight: 15 });
  if (body <= 0.35 * range && lower >= 0.55 * range && upper <= 0.2 * range) out.push({ name: 'Hammer / bullish pin bar', dir: 'long', weight: 12 });
  if (body <= 0.35 * range && upper >= 0.55 * range && lower <= 0.2 * range) out.push({ name: 'Shooting star / bearish pin bar', dir: 'short', weight: 12 });

  // Two-candle patterns
  const mid = (x) => (x.o + x.c) / 2;
  if (p.c < p.o && b.c > b.o && b.o < p.c && b.c > mid(p) && b.c < p.o) out.push({ name: 'Piercing line', dir: 'long', weight: 11 });
  if (p.c > p.o && b.c < b.o && b.o > p.c && b.c < mid(p) && b.c > p.o) out.push({ name: 'Dark cloud cover', dir: 'short', weight: 11 });
  if (p.c < p.o && b.c > b.o && Math.max(b.o, b.c) < p.o && Math.min(b.o, b.c) > p.c && body < bodyP * 0.6) out.push({ name: 'Bullish harami', dir: 'long', weight: 8 });
  if (p.c > p.o && b.c < b.o && Math.max(b.o, b.c) < p.c && Math.min(b.o, b.c) > p.o && body < bodyP * 0.6) out.push({ name: 'Bearish harami', dir: 'short', weight: 8 });
  const tol = 0.05 * range;
  if (Math.abs(b.l - p.l) <= tol && p.c < p.o && b.c > b.o) out.push({ name: 'Tweezer bottom', dir: 'long', weight: 10 });
  if (Math.abs(b.h - p.h) <= tol && p.c > p.o && b.c < b.o) out.push({ name: 'Tweezer top', dir: 'short', weight: 10 });

  // Three-candle patterns
  if (i >= 2) {
    const q = c[i - 2];
    const bodyQ = Math.abs(q.c - q.o);
    const rq = q.h - q.l;
    if (q.c < q.o && bodyQ >= 0.5 * rq && bodyP <= 0.35 * bodyQ && b.c > b.o && b.c > mid(q)) out.push({ name: 'Morning star', dir: 'long', weight: 16 });
    if (q.c > q.o && bodyQ >= 0.5 * rq && bodyP <= 0.35 * bodyQ && b.c < b.o && b.c < mid(q)) out.push({ name: 'Evening star', dir: 'short', weight: 16 });
    if (q.c > q.o && p.c > p.o && b.c > b.o && p.c > q.c && b.c > p.c && p.o > q.o && b.o > p.o) out.push({ name: 'Three white soldiers', dir: 'long', weight: 14 });
    if (q.c < q.o && p.c < p.o && b.c < b.o && p.c < q.c && b.c < p.c && p.o < q.o && b.o < p.o) out.push({ name: 'Three black crows', dir: 'short', weight: 14 });
  }
  return out;
}
