// Run: DATA_PROVIDER=demo DATA_DIR=/tmp/bb node test/backtestbot-test.js
import assert from 'node:assert/strict';
import { runBacktest } from '../src/backtestbot.js';
import { CONTRACTS } from '../src/broker.js';
const cfg = { maxContracts: 2, maxTrades: 2, maxDailyLoss: 150 };
const base = { days: 30, riskUsd: 100, minRR: 1.5, cfg, fee: 1, slipTicks: 1 };
const r = await runBacktest(base); let n = 0; const ok = (m) => console.log('ok  ', ++n, m);
assert.ok(r.trades > 0 && r.signals >= r.trades); ok(`runs (${r.trades} trades from ${r.signals} signals)`);
const all = r.recent.slice().reverse(); // oldest first within the last 40
for (let i = 1; i < all.length; i++) assert.ok(all[i].t >= all[i - 1].closedAt, 'positions overlap'); ok('one position at a time');
assert.ok(r.recent.every((t) => t.qty >= 1 && t.qty <= cfg.maxContracts)); ok('size capped by max contracts');
const byDay = {}; for (const t of r.recent) { const d = new Date(t.t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); byDay[d] = (byDay[d] || 0) + 1; }
assert.ok(Object.values(byDay).every((v) => v <= cfg.maxTrades)); ok('max trades per day');
for (const t of r.recent) { const sp = CONTRACTS[t.symbol]; const exp = Math.round(((t.dir === 'long' ? t.exit - t.fill : t.fill - t.exit) * sp.pointValue * t.qty - 1 * t.qty) * 100) / 100; assert.equal(t.pnl, exp); } ok('pnl math includes fees');
const free = await runBacktest({ ...base, fee: 0, slipTicks: 0 }); const costly = await runBacktest({ ...base, fee: 5, slipTicks: 3 });
assert.ok(costly.net <= free.net + 1e-6); ok(`costs lower the result (${free.net} free vs ${costly.net} with fees and slippage)`);
const strict = await runBacktest({ ...base, minRR: 6 }); assert.ok(strict.trades <= r.trades); ok('higher minimum reward:risk takes fewer trades');
const none = await runBacktest({ ...base, markets: ['NQ=F'], tfs: ['4h'], days: 1 }); assert.ok(none.trades >= 0 && Array.isArray(none.curve)); ok('tiny window returns cleanly');
console.log(n + ' backtest checks passed'); process.exit(0);
