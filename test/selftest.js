// Run: DATA_PROVIDER=demo DATA_DIR=/tmp/cp-test node test/selftest.js
import assert from 'node:assert/strict';
import { getCandles } from '../src/providers.js';
import { computeIndicators, findPivots } from '../src/indicators.js';
import { makeCtx, detect, signalPrinted } from '../src/setups.js';
import { backtest } from '../src/backtest.js';
import { normalizeTvSymbol, normalizeTvInterval, MARKETS } from '../src/markets.js';
import { scan } from '../src/scanner.js';
import { take, resolveAll, remove } from '../src/paper.js';

let pass = 0;
const ok = (name) => { pass++; console.log('ok  ', name); };

// 1) No look-ahead: detection at bar i must be identical whether or not later candles exist.
for (const [sym, tf] of [['ES=F', '15m'], ['EURUSD=X', '5m'], ['GC=F', '1h']]) {
  const full = await getCandles(sym, tf);
  const fctx = makeCtx(full, computeIndicators(full), findPivots(full));
  let compared = 0, withSetups = 0;
  for (let i = 300; i < full.length - 5; i += 7) {
    const cut = full.slice(0, i + 1);
    const cctx = makeCtx(cut, computeIndicators(cut), findPivots(cut));
    const a = detect(fctx, i), b = detect(cctx, i);
    assert.equal(a.length, b.length, `${sym} ${tf} bar ${i}: setup count differs`);
    for (let k = 0; k < a.length; k++) {
      for (const f of ['type', 'dir', 'entry', 'stop', 'target', 'confluence']) assert.equal(a[k][f], b[k][f], `${sym} ${tf} bar ${i} field ${f}`);
    }
    compared++; if (a.length) withSetups++;
  }
  assert.ok(withSetups > 0, `${sym} ${tf}: no setups found at all, detector too strict`);
  ok(`no look-ahead ${sym} ${tf} (${compared} bars, ${withSetups} with setups)`);
}

// 2) Signal candle rules
{
  const long = { dir: 'long', trigger: 100, stop: 95 };
  assert.ok(signalPrinted(long, { o: 99, h: 103, l: 98, c: 102.5 }));
  assert.ok(!signalPrinted(long, { o: 99, h: 103, l: 98, c: 99.5 }), 'closes below trigger');
  assert.ok(!signalPrinted(long, { o: 101, h: 103, l: 98, c: 100.5 }), 'weak close location');
  assert.ok(!signalPrinted(long, { o: 99, h: 103, l: 94, c: 102.9 }), 'traded through the stop');
  const short = { dir: 'short', trigger: 100, stop: 105 };
  assert.ok(signalPrinted(short, { o: 101, h: 102, l: 97, c: 97.4 }));
  assert.ok(!signalPrinted(short, { o: 101, h: 106, l: 97, c: 97.4 }), 'traded through the stop');
  ok('signal candle rules');
}

// 3) Backtest sanity
{
  const c = await getCandles('NQ=F', '15m');
  const stats = backtest(makeCtx(c, computeIndicators(c), findPivots(c)));
  const types = Object.keys(stats);
  assert.ok(types.length > 0);
  for (const t of types) {
    const s = stats[t];
    assert.ok(s.with.n <= s.setups && s.without.n <= s.setups);
    assert.ok(s.signalRate >= 0 && s.signalRate <= 1);
    if (s.with.n) assert.ok(s.with.winRate >= 0 && s.with.winRate <= 1);
  }
  ok(`backtest stats (${types.join(', ')})`);
}

// 4) TradingView symbol/interval mapping
assert.equal(normalizeTvSymbol('CME_MINI:ES1!'), 'ES=F');
assert.equal(normalizeTvSymbol('ES1!'), 'ES=F');
assert.equal(normalizeTvSymbol('FX:EURUSD'), 'EURUSD=X');
assert.equal(normalizeTvSymbol('OANDA:GBPUSD'), 'GBPUSD=X');
assert.equal(normalizeTvSymbol('COMEX:GC1!'), 'GC=F');
assert.equal(normalizeTvSymbol('AAPL'), null);
assert.equal(normalizeTvInterval('60'), '1h');
assert.equal(normalizeTvInterval('240'), '4h');
assert.equal(normalizeTvInterval('15'), '15m');
ok('TradingView mapping');

// 5) Full scan over every market and timeframe
{
  const r = await scan([], []);
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
  assert.equal(r.jobs, MARKETS.length * 5);
  for (const s of r.setups) {
    const sign = s.dir === 'long' ? 1 : -1;
    assert.ok((s.entry - s.stop) * sign > 0, 'stop on wrong side');
    assert.ok((s.target - s.entry) * sign > 0, 'target on wrong side');
    assert.ok(s.rr >= 1.0);
  }
  for (let i = 1; i < r.setups.length; i++) assert.ok(r.setups[i - 1].rank >= r.setups[i].rank, 'not sorted');
  ok(`full scan ${r.jobs} charts, ${r.setups.length} setups, ${r.stale} stale`);
}

// 6) Paper trade lifecycle on a synthetic confirmed setup (win, then loss)
{
  const c = await getCandles('ES=F', '15m');
  const last = c[c.length - 1];
  // Build a long that opens at the last candle so nothing has happened yet -> stays open
  const sec = 900;
  const mk = (id, stop, target) => ({ id, status: 'CONFIRMED', symbol: 'ES=F', name: 'E-mini S&P 500', tf: '15m', dir: 'long', label: 'test', entry: last.c, stop, target, barTime: last.t - 2 * sec + sec });
  const open = take(mk('t-open', last.c - 1e6, last.c + 1e6), 100);
  assert.equal(open.status, 'open');
  const older = c[c.length - 30];
  const win = take({ ...mk('t-win', older.l - 1e6, older.h + 0.0001), barTime: older.t - 2 * sec }, 100);
  const loss = take({ ...mk('t-loss', older.l + 0.0001, older.h + 1e6), barTime: older.t - 2 * sec }, 100);
  const all = await resolveAll();
  const byId = Object.fromEntries(all.map((t) => [t.id, t]));
  assert.equal(byId['t-open'].status, 'open');
  assert.equal(byId['t-win'].status, 'win');
  assert.equal(byId['t-loss'].status, 'loss');
  assert.equal(byId['t-loss'].pnl, -100);
  assert.throws(() => take(mk('t-open', 1, 2), 100), /Already taken/);
  assert.throws(() => take({ ...mk('x', 1, 2), status: 'WAITING' }, 100), /confirmed/);
  ['t-open', 't-win', 't-loss'].forEach(remove);
  ok('paper trades');
}

console.log(`\n${pass} checks passed`);
