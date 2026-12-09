# ScreenTrader PC runner (NinjaTrader 8)

Sends ScreenTrader's confirmed signals to NinjaTrader 8 on this computer, which routes them to your Lucid (or Sim) account.

## One-time setup
1. Install Node 18 or newer (nodejs.org) on the PC.
2. In NinjaTrader 8: Tools > Options > Automated trading interface > turn ON "AT Interface" (port 36973). Connect your Lucid account and a data feed.
3. Put `screentrader-runner.mjs` and `runner.env` in one folder. Edit `runner.env`.
4. On the ScreenTrader server (Railway) make sure `BROKER_PIN` is set. `TRADE_ROUTE` can stay unset.

## Test on Sim first (do not skip)
1. `node screentrader-runner.mjs --check` and read the output. It shows whether NinjaTrader answers and which files it writes. If it fails or the file list looks odd, send the output to Claude.
2. Set `NT_ACCOUNT=Sim101` and run `node screentrader-runner.mjs`. In the app: side menu > Auto-trade > unlock > Arm.
3. Let it place a few Sim trades. Check in NinjaTrader that each has an entry, a stop and a target.
4. Only then set `NT_ACCOUNT` to your Lucid account name and run with `--live`.

## Safety
- Refuses non-Sim accounts unless you pass `--live`.
- Closes the position if it cannot confirm the fill from NinjaTrader's files, or if price already moved past the stop or target.
- Server limits apply: max contracts, trades per day, one position at a time, signals older than 2 minutes ignored.
- The app's Flatten all button makes the runner close everything. Closing the runner window stops new orders but leaves open trades with their stop and target in NinjaTrader.
- The runner cannot see profit and loss, so the daily loss limit works as a worst case: the server stops placing trades once (trades today + 1) x your risk per trade would pass the limit, counting every trade as a full loss. Winners do not give the allowance back.
- With your own money there is no prop firm loss limit behind this. Keep risk per trade small and watch the account.
