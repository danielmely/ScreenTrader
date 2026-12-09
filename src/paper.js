// Paper trading: take a CONFIRMED setup, then resolve it against real candles (stop / target / timeout).
import { getCandles } from './providers.js';
import { TIMEFRAMES } from './markets.js';
import { load, save } from './store.js';

const MAX_BARS = 40;
let trades = load('paper.json', []);

export function take(setup, riskUsd) {
  if (setup.status !== 'CONFIRMED') throw new Error('Only confirmed signals can be taken');
  if (trades.some((t) => t.id === setup.id)) throw new Error('Already taken');
  const sec = TIMEFRAMES[setup.tf].sec;
  const t = {
    id: setup.id, symbol: setup.symbol, name: setup.name, tf: setup.tf, dir: setup.dir, label: setup.label,
    entry: setup.entry, stop: setup.stop, target: setup.target,
    riskUsd: Math.max(1, Number(riskUsd) || 100),
    openedAt: (setup.barTime + 2 * sec), // first candle that can be traded opens here (seconds)
    status: 'open', r: null, pnl: null, takenAt: Date.now(),
  };
  trades.unshift(t);
  save('paper.json', trades);
  return t;
}

export async function resolveAll() {
  let changed = false;
  for (const t of trades) {
    if (t.status !== 'open') continue;
    let c;
    try { c = await getCandles(t.symbol, t.tf); } catch { continue; }
    const s = t.dir === 'long' ? 1 : -1;
    const risk = Math.abs(t.entry - t.stop);
    const seen = c.filter((b) => b.t >= t.openedAt);
    for (let k = 0; k < seen.length; k++) {
      const b = seen[k];
      const hitStop = s === 1 ? b.l <= t.stop : b.h >= t.stop;
      const hitTarget = s === 1 ? b.h >= t.target : b.l <= t.target;
      if (hitStop) { t.status = 'loss'; t.r = -1; break; }
      if (hitTarget) { t.status = 'win'; t.r = Math.abs(t.target - t.entry) / risk; break; }
      if (k + 1 >= MAX_BARS) { t.r = ((b.c - t.entry) * s) / risk; t.status = t.r > 0 ? 'win' : 'loss'; break; }
    }
    if (t.status !== 'open') { t.pnl = Math.round(t.r * t.riskUsd * 100) / 100; changed = true; }
  }
  if (changed) save('paper.json', trades);
  return trades;
}

export function remove(id) {
  trades = trades.filter((t) => t.id !== id);
  save('paper.json', trades);
}

export const listTrades = () => trades;

export function clearAll() { trades = []; save('paper.json', trades); }
