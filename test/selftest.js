// Run: DATA_PROVIDER=demo DATA_DIR=/tmp/cp-test node test/selftest.js
import assert from 'node:assert/strict';
import { getCandles } from '../src/providers.js';
import { computeIndicators, findPivots } from '../src/indicators.js';
import { makeCtx, detect, signalPrinted } from '../src/setups.js';
import { backtest } from '../src/backtest.js';
import { normalizeTvSymbol, normalizeTvInterval, MARKETS, TIMEFRAMES } from '../src/markets.js';
import { scan, lagStatus } from '../src/scanner.js';
import { take, resolveAll, remove } from '../src/paper.js';

let pass = 0;
const ok = (name) => { pass++; console.log('ok  ', name); };

// 1) No look-ahead: detection at bar i must be identical whether or not later candles exist.
for (const [sym, tf] of [['ES=F', '15m'], ['EURUSD=X', '5m'], ['NQ=F', '1h']]) {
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
assert.equal(normalizeTvSymbol('OANDA:GBPUSD'), null);
assert.equal(normalizeTvSymbol('COMEX:GC1!'), null);
assert.equal(normalizeTvSymbol('MNQ1!'), 'NQ=F');
assert.equal(normalizeTvSymbol('CME_MINI:MES1!'), 'ES=F');
assert.equal(normalizeTvSymbol('AAPL'), null);
assert.equal(normalizeTvInterval('60'), '1h');
assert.equal(normalizeTvInterval('240'), '4h');
assert.equal(normalizeTvInterval('15'), '15m');
assert.equal(normalizeTvInterval('1'), null);
assert.equal(normalizeTvInterval('3'), null);
ok('TradingView mapping');

// every futures market has an embeddable chart symbol (CME/CBOT futures cannot be embedded for free)
for (const m of MARKETS) if (m.type === 'futures') assert.ok(m.chart && !/^(CME|CBOT|NYMEX|COMEX)/.test(m.chart), `${m.symbol} chart`);
ok('chart symbols');

// 5) Full scan over every market and timeframe
{
  const r = await scan([], []);
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
  assert.equal(r.jobs, MARKETS.length * Object.keys(TIMEFRAMES).length);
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
  // Targets come from the candles themselves so the outcome does not depend on how the demo data happens to move today.
  const after = c.slice(c.length - 30);
  const topHigh = Math.max(...after.map((x) => x.h)), lowLow = Math.min(...after.map((x) => x.l));
  const win = take({ ...mk('t-win', older.l - 1e6, topHigh), barTime: older.t - 2 * sec }, 100);
  const loss = take({ ...mk('t-loss', lowLow + 0.0001, older.h + 1e6), barTime: older.t - 2 * sec }, 100);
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

// 7) TradingView feed: bars merge over provider candles, bad input is rejected, snapshot is used
{
  const { addBar, snapshot } = await import('../src/feed.js');
  const base = await getCandles('NQ=F', '15m');
  const last = base[base.length - 1];
  const newT = last.t; // TradingView's version of the latest closed candle replaces the provider's
  const r = addBar({ symbol: 'CME_MINI:MNQ1!', tf: '15', t: newT, o: 1, h: 3, l: 0.5, c: 2, v: 5, adx: 30, diPlus: 25, diMinus: 10 });
  assert.equal(r.ok, true);
  const merged = await getCandles('NQ=F', '15m');
  assert.equal(merged[merged.length - 1].t, newT);
  assert.equal(merged[merged.length - 1].c, 2);
  assert.equal(merged.length, base.length);
  assert.equal(snapshot('NQ=F', '15m').adx, 30);
  // an older candle is replaced in place, and a candle still forming is ignored
  addBar({ symbol: 'CME_MINI:MNQ1!', tf: '15', t: base[base.length - 5].t, o: 7, h: 8, l: 6, c: 7.5 });
  addBar({ symbol: 'CME_MINI:MNQ1!', tf: '15', t: last.t + 900, o: 1, h: 2, l: 1, c: 1.5 });
  const m2 = await getCandles('NQ=F', '15m');
  assert.equal(m2[m2.length - 5].c, 7.5);
  assert.equal(m2.length, base.length);
  assert.equal(addBar({ symbol: 'AAPL', tf: '15', t: 1, o: 1, h: 1, l: 1, c: 1 }).ok, false);
  assert.equal(addBar({ symbol: 'CME_MINI:MNQ1!', tf: '15', t: newT, o: 1, h: 0, l: 5, c: 2 }).ok, false);
  ok('TradingView feed merge');
}

// 7b) Stale data classification
assert.deepEqual(lagStatus(100, 60), { stale: false, kind: null });
assert.equal(lagStatus(15 * 60, 60).kind, 'delayed'); // 1m chart, data 15 min behind
assert.equal(lagStatus(15 * 60, 900).stale, false); // 15m chart tolerates it
assert.equal(lagStatus(10 * 3600, 300).kind, 'closed');
ok('lag classification');

// 7c) Webhook body parsing
{
  const { parseWebhookBody, redact } = await import('../src/parse.js');
  assert.equal(parseWebhookBody('{"a":1}').ok, true);
  const r = parseWebhookBody('{"secret":"x","adx":.5,"diMinus":-.25,"t":26575.,"v":NaN}');
  assert.equal(r.ok, true); assert.equal(r.repaired, true);
  assert.deepEqual([r.body.adx, r.body.diMinus, r.body.t, r.body.v], [0.5, -0.25, 26575, null]);
  // Real payload TradingView sent for a continuous futures chart
  const real = '{"secret":"abc","type":"bar","symbol":"={"settlement-as-close":true,"symbol":"CME_MINI:MNQ1!"}","tf":"5","t":1796779800,"o":26562.25,"h":26598.75,"l":26541.75,"c":26592.25,"v":10912,"ema20":26607.0337107,"adx":26.26506522,"diPlus":12.02,"diMinus":22.82}';
  const rr = parseWebhookBody(real);
  assert.equal(rr.ok, true); assert.equal(rr.body.symbol, 'CME_MINI:MNQ1!'); assert.equal(rr.body.secret, 'abc'); assert.equal(rr.body.c, 26592.25);
  assert.equal(parseWebhookBody('hello').ok, false);
  assert.equal(redact('{"secret":"abc123","x":1}'), '{"secret":"***","x":1}');
  ok('webhook parsing');
}

// 8) Follow the TradingView chart that last reported
{
  const { getFollow } = await import('../src/follow.js');
  const { addAlert } = await import('../src/tv.js');
  await addAlert({ symbol: 'CME_MINI_DL:MNQ1!', tf: '5', side: 'short', price: 1 });
  const f = getFollow();
  assert.equal(f.symbol, 'NQ=F');
  assert.equal(f.tf, '5m');
  await addAlert({ symbol: 'CME_MINI_DL:MNQ1!', tf: '1', side: 'short', price: 1 });
  assert.equal(getFollow().tf, null); // 1m is not supported
  await addAlert({ symbol: 'FX:EURUSD', tf: '60', side: 'long', price: 1 });
  assert.deepEqual([getFollow().symbol, getFollow().tf], ['EURUSD=X', '1h']);
  // auto side: from price vs the alert candle's open; fade flips it; explicit side wins; fallback uses last candle
  const A = (o) => addAlert({ symbol: 'CME_MINI:ES1!', tf: '15', ...o });
  assert.deepEqual([(await A({ side: 'auto', open: 100, price: 105 })).side, (await A({ side: 'auto', open: 100, price: 105 })).sideSource], ['long', 'auto']);
  assert.equal((await A({ side: 'auto', open: 100, price: 95 })).side, 'short');
  assert.equal((await A({ side: 'auto', open: 100, price: 105, mode: 'fade' })).side, 'short');
  assert.equal((await A({ side: 'short', open: 100, price: 105 })).side, 'short');
  assert.equal((await A({ side: 'short', open: 100, price: 105 })).sideSource, 'alert');
  assert.equal((await A({ price: 1e9 })).side, 'long'); // no side, no open: compares to the last candle close
  assert.equal((await A({ price: 1 })).side, 'short');
  assert.equal((await A({ side: 'auto' })).side, null); // nothing to infer from
  const r1 = await scan(['NQ=F'], ['5m']);
  assert.equal(r1.errors.length, 0, JSON.stringify(r1.errors));
  ok('follow TradingView chart');
}

// 7) Volume: ratio uses only earlier bars, and a surge setup is found when heavy volume lines up with a wide breakout candle
{
  const { computeIndicators, findPivots } = await import('../src/indicators.js');
  const { detect, makeCtx } = await import('../src/setups.js');
  const base = await getCandles('ES=F', '15m');
  const c = base.map((b, k) => ({ ...b, v: 1000 }));
  const ind0 = computeIndicators(c);
  for (let k = 60; k < c.length; k++) { const a = ind0.atr[k]; if (c[k].h - c[k].l >= a) c[k].v = 4000; }
  const ind = computeIndicators(c);
  assert.ok(Number.isFinite(ind.volRatio[100]));
  // changing a FUTURE bar's volume must not change the ratio at an earlier bar
  const c2 = c.map((b) => ({ ...b })); c2[150].v = 99999;
  assert.equal(computeIndicators(c2).volRatio[120], ind.volRatio[120]);
  const ctx = makeCtx(c, ind, findPivots(c));
  let found = 0;
  for (let k = 60; k < c.length; k++) found += detect(ctx, k).filter((x) => x.type === 'volume').length;
  assert.ok(found > 0, 'no volume surge setups found');
  ok(`volume ratio no look-ahead, ${found} surge setups`);
}

console.log(`\n${pass} checks passed`);
