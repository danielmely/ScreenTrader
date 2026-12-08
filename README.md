# ScreenTrader

Day-trading setup scanner for futures and forex (5m, 15m, 30m, 1h, 4h).

- Scans every chosen market for key-level rejections, trend pullbacks, Bollinger reversions and breakouts, using candlestick patterns, swing levels, EMAs, bands, RSI and ATR.
- **Signal candle:** each setup comes with the exact condition the NEXT candle must meet to confirm it. The app backtests every setup type with and without that confirmation and shows both win rates, so the benefit is measured, not assumed.
- **TradingView:** alert webhooks (paid plan) add confluence when your own alerts agree with a setup. Charts use the TradingView widget.
- Suggest-only plus paper trading. Optional Telegram alerts.

## Run
    npm install
    npm run demo            # synthetic data
    WEBHOOK_SECRET=xxx npm start   # real data via Yahoo Finance

## Railway
Set the variables from `.env.example`. Start command: `npm start`.

## Limits
Yahoo Finance is an unofficial free feed (delayed and occasionally rate limited). The data layer is in `src/providers.js` and is meant to be swapped for a paid feed. Not financial advice.
