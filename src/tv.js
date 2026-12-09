// TradingView alert webhooks. TradingView can POST an alert to a URL; we store it and use it as extra confluence
// when it agrees with a scanner setup on the same market and direction.
import { normalizeTvSymbol, normalizeTvInterval } from './markets.js';
import { load, save } from './store.js';
import { setFollow } from './follow.js';
import { getCandles } from './providers.js';

const MAX_ALERTS = 200;
let alerts = load('tv-alerts.json', []);

const num = (x) => (x === null || x === undefined || x === '' ? null : Number.isFinite(Number(x)) ? Number(x) : null);

function explicitSide(body) {
  const raw = String(body.side ?? body.action ?? body.direction ?? body.signal ?? '').toLowerCase();
  if (/buy|long|bull|up/.test(raw)) return 'long';
  if (/sell|short|bear|down/.test(raw)) return 'short';
  return null; // "auto", empty or unknown
}

// When the alert does not say long or short, use the direction price was moving when it fired:
// above the alert candle's open (or the last closed candle if no open was sent) = long, below = short.
// "mode":"fade" flips it, for alerts set on levels where you trade the reversal instead of the break.
async function inferSide(body, symbol, tf, price) {
  let ref = num(body.open);
  if (ref === null && symbol && tf) {
    try { const c = await getCandles(symbol, tf); ref = c[c.length - 1].c; } catch { /* no reference */ }
  }
  if (ref === null || price === null || price === ref) return null;
  let dir = price > ref ? 'long' : 'short';
  if (String(body.mode ?? '').toLowerCase() === 'fade') dir = dir === 'long' ? 'short' : 'long';
  return dir;
}

export async function addAlert(body) {
  const symbol = normalizeTvSymbol(body.symbol ?? body.ticker);
  const tf = normalizeTvInterval(body.tf ?? body.interval);
  const price = num(body.price);
  let side = explicitSide(body);
  let sideSource = side ? 'alert' : null;
  if (!side) { side = await inferSide(body, symbol, tf, price); if (side) sideSource = 'auto'; }
  const alert = {
    at: Date.now(),
    rawSymbol: String(body.symbol ?? body.ticker ?? '').slice(0, 40),
    symbol, tf, side, sideSource, price,
    note: String(body.note ?? body.message ?? '').slice(0, 200),
  };
  setFollow({ symbol: alert.symbol, tf: alert.tf, source: 'alert' });
  alerts.unshift(alert);
  alerts = alerts.slice(0, MAX_ALERTS);
  save('tv-alerts.json', alerts);
  return alert;
}

export function listAlerts(n = 30) {
  return alerts.slice(0, n);
}

// Newest alert on the same market and direction within the last `maxAgeMin` minutes, or null.
export function recentAgree(symbol, dir, maxAgeMin = Number(process.env.TV_ALERT_MAX_AGE_MIN || 90)) {
  const cutoff = Date.now() - maxAgeMin * 60000;
  return alerts.find((a) => a.at >= cutoff && a.symbol === symbol && a.side === dir) || null;
}
