// TradingView alert webhooks. TradingView can POST an alert to a URL; we store it and use it as extra confluence
// when it agrees with a scanner setup on the same market and direction.
import { normalizeTvSymbol, normalizeTvInterval } from './markets.js';
import { load, save } from './store.js';
import { setFollow } from './follow.js';

const MAX_ALERTS = 200;
let alerts = load('tv-alerts.json', []);

function sideOf(body) {
  const raw = String(body.side ?? body.action ?? body.direction ?? body.signal ?? '').toLowerCase();
  if (/buy|long|bull|up/.test(raw)) return 'long';
  if (/sell|short|bear|down/.test(raw)) return 'short';
  return null;
}

export function addAlert(body) {
  const alert = {
    at: Date.now(),
    rawSymbol: String(body.symbol ?? body.ticker ?? '').slice(0, 40),
    symbol: normalizeTvSymbol(body.symbol ?? body.ticker),
    tf: normalizeTvInterval(body.tf ?? body.interval),
    side: sideOf(body),
    price: Number.isFinite(Number(body.price)) ? Number(body.price) : null,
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
