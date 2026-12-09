// Ready-made bots for the Bot tester. They are starting points, not proven strategies: each one says where it came from.
export const PRESETS = [
  { id: 'all-in-one', name: 'All-in-one: top filter sets', note: 'Holds the best filter sets from the Filter finder (5m, 15m and 30m, last 60 days) in one bot. A confirmed signal is taken when it fits any one of the sets, and each trade shows which set let it in. MNQ and MES only, because EUR/USD has no volume data. Many sets overlap (trend + volume 1x already covers the stricter ones), and it was found on 60 days of data, so forward test it.',
    cfg: { markets: ['NQ=F', 'ES=F'], tfs: ['5m', '15m', '30m'], minRR: 1.5, combos: [
      { keys: ['trend', 'super', 'vwap', 'vol'], th: { vol: 1.2, conf: 65, rr: 2.5 } },
      { keys: ['trend', 'super', 'vol'], th: { vol: 1, conf: 65, rr: 2.5 } },
      { keys: ['trend', 'vol'], th: { vol: 1, conf: 65, rr: 2.5 } },
      { keys: ['trend', 'super', 'rsi', 'conf'], th: { vol: 1.2, conf: 55, rr: 2.5 } },
      { keys: ['trend', 'super', 'vwap', 'rsi', 'conf'], th: { vol: 1.2, conf: 55, rr: 2.5 } },
      { keys: ['htf', 'vol', 'session'], th: { vol: 1, conf: 65, rr: 2.5 } },
      { keys: ['trend', 'super', 'vol'], th: { vol: 1.5, conf: 65, rr: 2.5 } },
      { keys: ['trend', 'vwap', 'vol'], th: { vol: 1.5, conf: 65, rr: 2.5 } },
      { keys: ['trend', 'super', 'vol'], th: { vol: 1.2, conf: 65, rr: 2.5 } } ] } },
  { id: 'trend-super-vol', name: 'Trend + Supertrend + Volume', note: 'Best result of the Filter finder on the last 60 days of 5m, 15m and 30m data (about +0.5R per trade). Only 60 days in one market mood, so treat it as a lead to forward test.',
    cfg: { markets: ['NQ=F', 'ES=F'], tfs: ['5m', '15m', '30m'], required: ['trend', 'super', 'vol'], th: { vol: 1, conf: 65, rr: 2.5 }, minRR: 1.5 } },
  { id: 'hourly-pullback', name: 'Hourly major-MA pullback', note: 'The one lead the Strategy finder found over a year: pullbacks to a major moving average on the 1 hour chart. Few trades and positive in only 2 of 4 quarters.',
    cfg: { tfs: ['1h'], kinds: ['mapull'], minRR: 1.5 } },
  { id: 'everything', name: 'Take every signal', note: 'No filters, every market and timeframe. A baseline to compare other bots against.',
    cfg: { minRR: 1.5 } },
];
