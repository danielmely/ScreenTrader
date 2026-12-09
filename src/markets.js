// Markets and timeframes the scanner knows about.
// `chart` is the symbol shown in the embedded TradingView widget: CME/CBOT futures cannot be embedded for free,
// so futures show the closest free CFD instead. Forex charts use `tv` directly.
// `symbol` is the Yahoo Finance symbol used for data; `tv` is the TradingView symbol used for the chart widget
// and for matching incoming TradingView alerts.

export const MARKETS = [
  // Futures (continuous front month)
  { symbol: 'ES=F', name: 'E-mini S&P 500', type: 'futures', tv: 'CME_MINI:ES1!', chart: 'OANDA:SPX500USD' },
  { symbol: 'NQ=F', name: 'E-mini Nasdaq 100', type: 'futures', tv: 'CME_MINI:NQ1!', chart: 'OANDA:NAS100USD' },
  { symbol: 'YM=F', name: 'E-mini Dow', type: 'futures', tv: 'CBOT_MINI:YM1!', chart: 'OANDA:US30USD' },
  { symbol: 'RTY=F', name: 'E-mini Russell 2000', type: 'futures', tv: 'CME_MINI:RTY1!', chart: 'OANDA:US2000USD' },
  { symbol: 'CL=F', name: 'Crude Oil', type: 'futures', tv: 'NYMEX:CL1!', chart: 'TVC:USOIL' },
  { symbol: 'GC=F', name: 'Gold', type: 'futures', tv: 'COMEX:GC1!', chart: 'OANDA:XAUUSD' },
  { symbol: 'SI=F', name: 'Silver', type: 'futures', tv: 'COMEX:SI1!', chart: 'OANDA:XAGUSD' },
  { symbol: 'NG=F', name: 'Natural Gas', type: 'futures', tv: 'NYMEX:NG1!', chart: 'OANDA:NATGASUSD' },
  { symbol: '6E=F', name: 'Euro FX futures', type: 'futures', tv: 'CME:6E1!', chart: 'FX:EURUSD' },
  // Forex
  { symbol: 'EURUSD=X', name: 'EUR/USD', type: 'forex', tv: 'FX:EURUSD' },
  { symbol: 'GBPUSD=X', name: 'GBP/USD', type: 'forex', tv: 'FX:GBPUSD' },
  { symbol: 'USDJPY=X', name: 'USD/JPY', type: 'forex', tv: 'FX:USDJPY' },
  { symbol: 'AUDUSD=X', name: 'AUD/USD', type: 'forex', tv: 'FX:AUDUSD' },
  { symbol: 'USDCAD=X', name: 'USD/CAD', type: 'forex', tv: 'FX:USDCAD' },
  { symbol: 'USDCHF=X', name: 'USD/CHF', type: 'forex', tv: 'FX:USDCHF' },
  { symbol: 'NZDUSD=X', name: 'NZD/USD', type: 'forex', tv: 'FX:NZDUSD' },
  { symbol: 'EURJPY=X', name: 'EUR/JPY', type: 'forex', tv: 'FX:EURJPY' },
  { symbol: 'GBPJPY=X', name: 'GBP/JPY', type: 'forex', tv: 'FX:GBPJPY' },
];

// sec: candle length. yahoo: Yahoo interval. range: how much history to pull. resample: combine N source bars.
// tv: TradingView widget interval.
export const TIMEFRAMES = {
  '1m': { sec: 60, yahoo: '1m', range: '5d', tv: '1' },
  '5m': { sec: 300, yahoo: '5m', range: '10d', tv: '5' },
  '15m': { sec: 900, yahoo: '15m', range: '30d', tv: '15' },
  '30m': { sec: 1800, yahoo: '30m', range: '55d', tv: '30' },
  '1h': { sec: 3600, yahoo: '60m', range: '120d', tv: '60' },
  '4h': { sec: 14400, yahoo: '60m', range: '365d', tv: '240', resample: 4 },
};

// Timeframes scanned when none are chosen (1m is only used when you pick it or follow a 1m TradingView chart).
export const DEFAULT_TFS = ['5m', '15m', '30m', '1h', '4h'];

export const bySymbol = new Map(MARKETS.map((m) => [m.symbol, m]));

// Micro contracts track the same price as their E-mini / full-size contract, so they map to that data.
const MICRO_ALIASES = { MNQ: 'NQ=F', MES: 'ES=F', MYM: 'YM=F', M2K: 'RTY=F', MGC: 'GC=F', MCL: 'CL=F', SIL: 'SI=F' };

// TradingView ticker (e.g. "CME_MINI:ES1!", "FX:EURUSD", "ES1!", "EURUSD") -> our symbol, or null.
export function normalizeTvSymbol(raw) {
  if (!raw) return null;
  let s = String(raw).toUpperCase().trim();
  if (s.includes(':')) s = s.split(':').pop();
  s = s.replace(/\s+/g, '');
  const micro = s.replace(/1!$/, '');
  if (MICRO_ALIASES[micro] && (s === micro || s === micro + '1!')) return MICRO_ALIASES[micro];
  for (const m of MARKETS) {
    const tvTicker = m.tv.split(':').pop().toUpperCase();
    if (s === tvTicker) return m.symbol;
    if (m.type === 'futures') {
      const root = tvTicker.replace(/1!$/, '');
      if (s === root || s === root + '1!' || /^[A-Z0-9]+[FGHJKMNQUVXZ]\d{1,4}$/.test(s) && s.startsWith(root) && s.length <= root.length + 5) return m.symbol;
    }
  }
  return null;
}

// TradingView alert {{interval}} values ("5", "15", "60", "240", "1H", "4H") -> our timeframe key, or null.
export function normalizeTvInterval(raw) {
  if (!raw) return null;
  const s = String(raw).toLowerCase().trim();
  const map = { '1': '1m', '1m': '1m', '5': '5m', '5m': '5m', '15': '15m', '15m': '15m', '30': '30m', '30m': '30m', '60': '1h', '1h': '1h', '240': '4h', '4h': '4h' };
  return map[s] ?? null;
}
