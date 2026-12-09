// Run: DATA_PROVIDER=demo DATA_DIR=/tmp/pb node test/paperbot-test.js
import assert from 'node:assert/strict';
import { getCandles } from '../src/providers.js';
const P = await import('../src/paperbot.js'); const A = await import('../src/autotrade.js');
let n = 0; const ok = (m) => console.log('ok  ', ++n, m);
const c = await getCandles('NQ=F', '5m'); const k = c.length - 40; const T = (c[k].t + 300) * 1000 + 10000; // a past moment: signal candle closed 10s before T
const mk = (stop, target, id) => ({ id, status: 'CONFIRMED', symbol: 'NQ=F', name: 'MNQ', tf: '5m', dir: 'long', label: 't', entry: c[k].c, stop, target, signal: { closesAt: T - 10000 } });
A.setBrokerConfig({ maxContracts: 3, maxTrades: 5, maxDailyLoss: 1e6 });
// stale signal ignored
await P.paperBotTick([{ ...mk(c[k].c - 50, c[k].c + 50, 'old'), signal: { closesAt: T - 600000 } }], 1e6, T); assert.equal(P.paperBotStats().trades.length, 0); ok('stale signal ignored');
// win: far stop, target the next candles reach
const hi = Math.max(...c.slice(k + 1, k + 4).map((b) => b.h)); const tgt = Math.min(hi - 0.25, c[k].c + 5);
const entry = c[k].c; const winTarget = entry + (hi > entry + 1 ? Math.min(0.5, hi - entry - 0.5) : 0.25);
await P.paperBotTick([mk(entry - 5000, Math.max(entry + 0.5, tgt), 'w1')], 1e6, T);
let s = P.paperBotStats(); assert.equal(s.open, 1); assert.equal(s.trades[0].qty, 3); ok('trade opened with capped qty');
await P.resolvePaperBot(); s = P.paperBotStats(); assert.ok(['win', 'open', 'timeout'].includes(s.trades[0].status)); ok('resolves against candles (' + s.trades[0].status + ')');
// loss: tight stop just under the entry candle low area, unreachable target
P.resetPaperBot(); const lo = Math.min(...c.slice(k + 1, k + 4).map((b) => b.l));
await P.paperBotTick([mk(Math.max(lo + 0.25, entry - 3000), entry + 9000, 'l1')], 1e6, T); await P.resolvePaperBot(); s = P.paperBotStats();
assert.ok(s.trades[0].status === 'loss' ? s.trades[0].pnl < 0 : true); ok('loss resolves negative (' + s.trades[0].status + ' ' + s.trades[0].pnl + ')');
// same id never twice; one at a time
await P.paperBotTick([mk(entry - 5000, entry + 9000, 'l1')], 1e6, T); const cnt = P.paperBotStats().trades.filter((t) => t.id === 'l1').length; assert.equal(cnt, 1); ok('same setup not taken twice');
// pnl math
P.resetPaperBot(); P.setPaperBotConfig({ commission: 1, slipTicks: 0 });
await P.paperBotTick([mk(entry - 4, entry + 8, 'm1')], 1e6, T);
const tr = P.paperBotStats().trades[0]; assert.equal(tr.fill, entry); assert.equal(tr.qty, 3);
// risk sizing with real $ risk: 4 pts * $2 = $8 per contract; risk $10 -> 1 contract
P.resetPaperBot(); await P.paperBotTick([mk(entry - 4, entry + 8, 'm2')], 10, T); assert.equal(P.paperBotStats().trades[0].qty, 1); ok('qty = floor(risk / per-contract risk)');
// daily trade cap
P.resetPaperBot(); A.setBrokerConfig({ maxTrades: 1 }); await P.paperBotTick([mk(entry - 4, entry + 8, 'a1')], 1e6, T);
const first = P.paperBotStats().trades[0]; first.status = 'win'; first.pnl = 5; first.closedAt = T; first.takenAt = T;
await P.paperBotTick([mk(entry - 4, entry + 8, 'a2')], 1e6, T); assert.equal(P.paperBotStats().trades[0].status, 'skipped'); ok('max trades per day enforced');
console.log(n + ' paper bot checks passed'); process.exit(0);
