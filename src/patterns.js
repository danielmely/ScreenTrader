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
  return out;
}
