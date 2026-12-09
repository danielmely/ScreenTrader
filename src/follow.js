// Remembers which TradingView chart (market + timeframe) last sent us something, so the app can follow it.
// TradingView does not tell outside apps which chart is open, so "open chart" means the chart whose alert or
// indicator most recently reached the webhook.
let last = null;

export function setFollow({ symbol, tf, source }) {
  if (!symbol) return;
  last = { symbol, tf: tf || null, source, at: Date.now() };
}

export const getFollow = () => last;
