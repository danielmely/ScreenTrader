// Scans markets x timeframes, finds setups on the latest closed candles, attaches backtest stats and ranks them.
import { MARKETS, TIMEFRAMES, DEFAULT_TFS, bySymbol } from './markets.js';
import { getCandles } from './providers.js';
import { computeIndicators, findPivots } from './indicators.js';
import { makeCtx, detect, signalPrinted, signalText } from './setups.js';
import { backtest } from './backtest.js';
import { recentAgree } from './tv.js';
import { snapshot } from './feed.js';

const SHRINK = 10; // pseudo-trades of "zero edge" mixed into every estimate so small samples don't look great
const MIN_SAMPLE = 10;

function statsFor(stats, type) {
  const st = stats[type];
  if (!st) return null;
  const evWith = st.with.sumR / (st.with.n + SHRINK);
  const evWithout = st.without.sumR / (st.without.n + SHRINK);
  return { setups: st.setups, signalRate: st.signalRate, with: st.with, without: st.without, evWith, evWithout };
}

// Why a chart has no fresh candle: 'delayed' = data feed is behind (free Yahoo data lags 10-20 min), 'closed' = market looks shut.
export function lagStatus(lagSec, tfSec) {
  if (lagSec <= 2 * tfSec) return { stale: false, kind: null };
  return { stale: true, kind: lagSec <= 45 * 60 ? 'delayed' : 'closed' };
}

async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let k = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (k < items.length) {
      const idx = k++;
      out[idx] = await fn(items[idx], idx);
    }
  }));
  return out;
}

export async function analyze(market, tfKey, { force = false } = {}) {
  const tf = TIMEFRAMES[tfKey];
  const c = await getCandles(market.symbol, tfKey, { force });
  const n = c.length;
  const ind = computeIndicators(c);
  const pivots = findPivots(c);
  const ctx = makeCtx(c, ind, pivots);
  const stats = backtest(ctx);

  const nowSec = Math.floor(Date.now() / 1000);
  const lastEnd = c[n - 1].t + tf.sec;
  const lagSec = nowSec - lastEnd;
  const { stale, kind: staleKind } = lagStatus(lagSec, tf.sec);
  const found = [];

  if (!stale) {
    const finalize = (s, status) => {
      const st = statsFor(stats, s.type);
      const tvHit = recentAgree(market.symbol, s.dir);
      const snap = snapshot(market.symbol, tfKey);
      const adxOk = !!snap && snap.adx >= 25 && (s.dir === 'long' ? snap.diPlus > snap.diMinus : snap.diMinus > snap.diPlus);
      const confluence = Math.min(100, s.confluence + (tvHit ? 15 : 0) + (adxOk ? 8 : 0));
      const reasons = [...s.reasons];
      if (tvHit) reasons.push(`TradingView alert agrees${tvHit.note ? ` (${tvHit.note})` : ''}`);
      if (adxOk) reasons.push(`ADX ${snap.adx.toFixed(0)} with ${s.dir === 'long' ? '+DI above -DI' : '-DI above +DI'} (from your TradingView chart)`);
      const ev = st ? st.evWith : 0;
      const sampleOk = !!st && st.with.n >= MIN_SAMPLE;
      const id = `${market.symbol}|${tfKey}|${s.type}|${s.dir}|${s.barTime}`;
      return {
        id, symbol: market.symbol, name: market.name, mkType: market.type, tv: market.tv, chart: market.chart || market.tv, tf: tfKey, tvInterval: tf.tv,
        status, type: s.type, label: s.label, dir: s.dir, barTime: s.barTime,
        entry: s.entry, stop: s.stop, target: s.target, rr: s.rr, trigger: s.trigger,
        confluence, reasons, tvAgree: !!tvHit, tvFeed: !!snap, lastClose: c[n - 1].c,
        signal: {
          text: signalText(s),
          opensAt: (s.barTime + tf.sec) * 1000,
          closesAt: (s.barTime + 2 * tf.sec) * 1000,
        },
        stats: st, ev, sampleOk,
        edge: sampleOk && ev >= 0.05,
        rank: ev + confluence / 600 + (status === 'CONFIRMED' ? 0.1 : 0),
      };
    };

    // Setup on the latest closed candle: waiting for the signal candle.
    for (const s of detect(ctx, n - 1)) found.push(finalize(s, 'WAITING'));

    // Setup one candle earlier whose signal candle just printed: confirmed, enter on the next open.
    const prev = detect(ctx, n - 2);
    for (const s of prev) {
      if (!signalPrinted(s, c[n - 1])) continue;
      const entry = c[n - 1].c;
      const sign = s.dir === 'long' ? 1 : -1;
      const risk = (entry - s.stop) * sign, reward = (s.target - entry) * sign;
      if (!(risk > 0) || reward / risk < 1.0) continue;
      const f = finalize({ ...s, entry }, 'CONFIRMED');
      f.rr = reward / risk;
      found.push(f);
    }
  }
  return { symbol: market.symbol, tf: tfKey, stale, staleKind, lagMin: Math.round(lagSec / 60), lastCandle: c[n - 1].t * 1000, candles: n, setups: found };
}

export async function scan(symbols, tfKeys, opts = {}) {
  const markets = (symbols?.length ? symbols : MARKETS.map((m) => m.symbol)).map((s) => bySymbol.get(s)).filter(Boolean);
  const tfs = (tfKeys?.length ? tfKeys : DEFAULT_TFS).filter((t) => TIMEFRAMES[t]);
  const jobs = [];
  for (const m of markets) for (const t of tfs) jobs.push([m, t]);
  const errors = [];
  let staleCount = 0;
  const delayed = [];
  const results = await pool(jobs, 4, async ([m, t]) => {
    try {
      return await analyze(m, t, opts);
    } catch (e) {
      errors.push({ symbol: m.symbol, tf: t, error: e.message });
      return null;
    }
  });
  const setups = [];
  for (const r of results) {
    if (!r) continue;
    if (r.stale && r.staleKind === 'delayed') delayed.push({ symbol: r.symbol, tf: r.tf, lagMin: r.lagMin });
    else if (r.stale) staleCount++;
    setups.push(...r.setups);
  }
  // Hide setups where this chart's own history says waiting for the signal candle makes things worse
  // (negative expectancy, or lower average R than taking the setup candle alone). Too few trades to judge keeps the setup.
  let hidden = 0;
  for (let i = setups.length - 1; i >= 0; i--) {
    const st = setups[i].stats;
    if (st && st.with.n >= 3 && (st.evWith <= 0 || (st.without.avgR != null && st.with.avgR != null && st.with.avgR < st.without.avgR))) { setups.splice(i, 1); hidden++; }
  }
  setups.sort((a, b) => b.rank - a.rank);
  return { scannedAt: Date.now(), jobs: jobs.length, stale: staleCount, delayed, errors, hidden, best: setups[0] || null, setups: setups.slice(0, 40) };
}
