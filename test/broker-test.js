// Run: DATA_DIR=/tmp/br-test node test/broker-test.js   (uses a fake Tradovate server, no real orders)
import http from 'node:http';
import assert from 'node:assert/strict';

const calls = [];
let failOco = false, pos = [], orders = [], pnl = 0;
const srv = http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
    const body = b ? JSON.parse(b) : {}; const p = req.url.replace(/\?.*/, '');
    calls.push({ p, body, auth: req.headers.authorization });
    const send = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (p === '/v1/auth/accesstokenrequest') return send({ accessToken: 'T', expirationTime: new Date(Date.now() + 4800000).toISOString() });
    if (p === '/v1/account/list') return send([{ id: 7, name: 'AMP123', active: true }]);
    if (p === '/v1/contract/suggest') return send([{ id: 1, name: 'MNQZ6', contractMaturityId: 11 }, { id: 2, name: 'MNQH7', contractMaturityId: 12 }, { id: 3, name: 'MNQ', }]);
    if (p === '/v1/contractMaturity/item') return send({ expirationDate: req.url.endsWith('11') ? new Date(Date.now() + 1 * 86400000).toISOString() : new Date(Date.now() + 60 * 86400000).toISOString() });
    if (p === '/v1/position/list') return send(pos);
    if (p === '/v1/order/list') return send(orders);
    if (p === '/v1/cashBalance/getcashbalancesnapshot') return send({ realizedPnL: pnl, openPnL: 0 });
    if (p === '/v1/order/placeorder') { pos = [{ accountId: 7, contractId: 2, netPos: body.action === 'Buy' ? body.orderQty : -body.orderQty }]; return send({ orderId: 100 }); }
    if (p === '/v1/fill/list') return send([{ orderId: 100, qty: 1, price: 20010.25 }]);
    if (p === '/v1/order/placeoco') return failOco ? send({ failureText: 'nope' }) : send({ orderId: 101 });
    if (p === '/v1/order/liquidateposition') { pos = []; return send({ ok: true }); }
    if (p === '/v1/order/cancelorder') return send({ ok: true });
    send({ errorText: 'unknown ' + p }, 404);
  });
});
await new Promise((r) => srv.listen(0, r));
process.env.TRADOVATE_BASE = `http://127.0.0.1:${srv.address().port}/v1`;
Object.assign(process.env, { TRADOVATE_USERNAME: 'u', TRADOVATE_PASSWORD: 'p', TRADOVATE_CID: '1', TRADOVATE_SECRET: 's', TELEGRAM_BOT_TOKEN: '', TELEGRAM_CHAT_ID: '' });
const A = await import('../src/autotrade.js');
const B = await import('../src/broker.js');

let n = 0; const ok = (m) => console.log('ok  ', ++n, m);
const now = Date.now();
const mk = (o = {}) => ({ id: 'NQ=F|5m|x|long|' + Math.random(), status: 'CONFIRMED', symbol: 'NQ=F', name: 'MNQ', tf: '5m', dir: 'long', label: 'test', entry: 20000, stop: 19980, target: 20040, signal: { closesAt: now - 20000 }, ...o });

// disarmed does nothing
await A.maybeTrade([mk()], 100, now); assert.equal(calls.filter((c) => c.p.includes('placeorder')).length, 0); ok('disarmed places nothing');
await A.setArmed(true);
// stale (delayed data) skipped
await A.maybeTrade([mk({ signal: { closesAt: now - 15 * 60000 } })], 100, now); assert.equal(calls.filter((c) => c.p.includes('placeorder')).length, 0); ok('stale signal skipped');
// waiting skipped
await A.maybeTrade([mk({ status: 'WAITING' })], 100, now); assert.equal(calls.filter((c) => c.p.includes('placeorder')).length, 0); ok('waiting setup skipped');
// good trade: risk 20 pts * $2 = $40 -> qty floor(100/40)=2 but maxContracts default 1
await A.maybeTrade([mk()], 100, now);
const po = calls.find((c) => c.p.endsWith('/placeorder')); assert.ok(po); assert.equal(po.body.symbol, 'MNQH7', 'skips contract expiring in 1 day'); assert.equal(po.body.orderQty, 1); assert.equal(po.body.isAutomated, true); assert.equal(po.auth, 'Bearer T');
const oco = calls.find((c) => c.p.endsWith('/placeoco')); assert.equal(oco.body.action, 'Sell'); assert.equal(oco.body.price, 20050.25, 'target from fill 20010.25 + 40'); assert.equal(oco.body.other.stopPrice, 19990.25);
ok('long bracket measured from fill, front month picked, qty capped');
// one position at a time
calls.length = 0; await A.maybeTrade([mk()], 100, now); assert.equal(calls.filter((c) => c.p.endsWith('/placeorder')).length, 0); ok('no second trade while a position is open');
// disarm happens on order problem; bracket failure flattens
pos = []; await A.setArmed(true); failOco = true; calls.length = 0;
await A.maybeTrade([mk()], 100, now);
assert.ok(calls.some((c) => c.p.endsWith('/liquidateposition')), 'flattened'); assert.equal(A.isArmed(), false, 'disarmed after failure'); assert.equal(pos.length, 0); ok('bracket failure flattens and disarms');
failOco = false;
// short is mirrored
await A.setArmed(true); pos = []; calls.length = 0; A.setBrokerConfig({ maxTrades: 5, maxContracts: 3 });
await A.maybeTrade([mk({ dir: 'short', entry: 20000, stop: 20020, target: 19960 })], 100, now);
const oco2 = calls.find((c) => c.p.endsWith('/placeoco')); assert.equal(oco2.body.action, 'Buy'); assert.equal(oco2.body.price, 19970.25); assert.equal(oco2.body.other.stopPrice, 20030.25); assert.equal(calls.find((c) => c.p.endsWith('/placeorder')).body.orderQty, 2); ok('short mirrored, qty = floor(100/40)=2');
// daily loss limit flattens
pnl = -250; await A.guardTick(); assert.equal(A.isArmed(), false); ok('daily loss limit flattens and disarms');
// trade too big for risk skipped
pnl = 0; pos = []; await A.setArmed(true); calls.length = 0;
await A.maybeTrade([mk({ entry: 20000, stop: 19900, target: 20200 })], 100, now); assert.equal(calls.filter((c) => c.p.endsWith('/placeorder')).length, 0); ok('trade whose 1 contract exceeds risk is skipped');
// same setup never retried
const s = mk(); pos = []; await A.maybeTrade([s], 100, now); calls.length = 0; pos = []; await A.maybeTrade([s], 100, now); assert.equal(calls.filter((c) => c.p.endsWith('/placeorder')).length, 0); ok('same setup not traded twice');
// max trades per day
A.setBrokerConfig({ maxTrades: 1 }); pos = []; await A.setArmed(true); calls.length = 0; await A.maybeTrade([mk()], 100, now); assert.equal(calls.filter((c) => c.p.endsWith('/placeorder')).length, 0); ok('max trades per day enforced');
assert.equal(B.roundTick(20010.1, 0.25), 20010); ok('tick rounding');
srv.close(); console.log(`${n} broker checks passed`); process.exit(0);
