// Ready-made bots for the Bot tester. They are starting points, not proven strategies: each one says where it came from.
export const PRESETS = [
  { id: 'trend-super-vol', name: 'Trend + Supertrend + Volume', note: 'Best result of the Filter finder on the last 60 days of 5m, 15m and 30m data (about +0.5R per trade). Only 60 days in one market mood, so treat it as a lead to forward test.',
    cfg: { markets: ['NQ=F', 'ES=F'], tfs: ['5m', '15m', '30m'], required: ['trend', 'super', 'vol'], th: { vol: 1, conf: 65, rr: 2.5 }, minRR: 1.5 } },
  { id: 'hourly-pullback', name: 'Hourly major-MA pullback', note: 'The one lead the Strategy finder found over a year: pullbacks to a major moving average on the 1 hour chart. Few trades and positive in only 2 of 4 quarters.',
    cfg: { tfs: ['1h'], kinds: ['mapull'], minRR: 1.5 } },
  { id: 'everything', name: 'Take every signal', note: 'No filters, every market and timeframe. A baseline to compare other bots against.',
    cfg: { minRR: 1.5 } },
];
