// Run: DATA_DIR=/tmp/rn node test/runner-test.js  (fake NinjaTrader + the real auto-trade logic, no real orders)
import http from 'node:http'; import net from 'node:net'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process'; import assert from 'node:assert/strict';
process.env.TRADE_ROUTE = 'runner'; process.env.TELEGRAM_BOT_TOKEN = ''; process.env.TELEGRAM_CHAT_ID = '';
const A = await import('../src/autotrade.js');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-out-'));
const cmds = []; let fillMode = 'ok';
const nt = net.createServer((s) => { let b = ''; s.on('data', (d) => (b += d)); s.on('end', () => {
  for (const line of b.split('\n').filter(Boolean)) { cmds.push(line); const f = line.split(';');
    if (f[0] === 'PLACE' && f[10]?.startsWith('ent') && fillMode === 'ok') setTimeout(() => fs.writeFileSync(path.join(out, `MNQ 03-27_Sim101_position.txt`), `${f[3] === 'BUY' ? 'LONG' : 'SHORT'};${f[4]};20010.25`), 300);
    if (f[0] === 'CLOSEPOSITION') fs.writeFileSync(path.join(out, `MNQ 03-27_Sim101_position.txt`), 'FLAT;0;0');
  } }); });
await new Promise((r) => nt.listen(0, r));
const web = http.createServer(async (req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', async () => {
  const u = new URL(req.url, 'http://x'); let j;
  if (u.pathname.endsWith('/poll')) j = A.runnerPoll(Object.fromEntries(u.searchParams)); else if (u.pathname.endsWith('/report')) j = await A.runnerReport(JSON.parse(b));
  res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); }); });
await new Promise((r) => web.listen(0, r));
const run = (extra = [], env = {}) => { const c = spawn('node', ['runner/screentrader-runner.mjs', ...extra], { env: { ...process.env, ST_SERVER: `http://127.0.0.1:${web.address().port}`, ST_PIN: 'x', NT_ACCOUNT: 'Sim101', NT_PORT: String(nt.address().port), NT_OUTGOING: out, ...env } }); let log = ''; c.stdout.on('data', (d) => (log += d)); c.stderr.on('data', (d) => (log += d)); c.getLog = () => log; return c; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); let n = 0; const ok = (m) => console.log('ok  ', ++n, m);
const mk = () => ({ id: 'NQ=F|5m|x|long|' + Math.random(), status: 'CONFIRMED', symbol: 'NQ=F', name: 'MNQ', tf: '5m', dir: 'long', label: 'test', entry: 20000, stop: 19990, target: 20030, signal: { closesAt: Date.now() - 10000 } });

// refuses a non-sim account without --live
{ const c = run([], { NT_ACCOUNT: 'LT1234' }); await sleep(800); assert.match(c.getLog(), /not a Sim account/); c.kill(); ok('refuses real account without --live'); }
const c = run(); await sleep(2500);
// arming works once the runner is connected
await A.setArmed(true); assert.equal(A.isArmed(), true); ok('arm allowed when runner connected');
await A.maybeTrade([mk()], 100); await sleep(6000);
const placed = cmds.filter((x) => x.startsWith('PLACE'));
assert.equal(placed.length, 3, 'entry + stop + target: ' + cmds.join(' | '));
assert.match(placed[0], /PLACE;Sim101;MNQ \d\d-\d\d;BUY;1;MARKET/); assert.match(placed[1], /;SELL;1;STOP;0;19990;GTC;ST\d+;stp/); assert.match(placed[2], /;SELL;1;LIMIT;20030;0;GTC;ST\d+;tgt/);
assert.equal(placed[1].split(';')[9], placed[2].split(';')[9], 'same OCO id'); ok('entry, stop and target sent with shared OCO id');
assert.equal((await A.status()).tradesToday >= 1, true); ok('trade reported back to the server');
// position open: no second order
cmds.length = 0; await A.maybeTrade([mk()], 100); await sleep(3000); assert.equal(cmds.filter((x) => x.startsWith('PLACE')).length, 0); ok('no second order while position open');
A.setBrokerConfig({ maxDailyLoss: 300, maxTrades: 5 });
// flatten
await A.flattenNow('test'); await sleep(3500); assert.ok(cmds.some((x) => x.startsWith('CLOSEPOSITION')) && A.isArmed() === false); ok('flatten closes and disarms');
// fill not confirmed -> closes position and disarms
fs.writeFileSync(path.join(out, 'MNQ 03-27_Sim101_position.txt'), 'FLAT;0;0'); await sleep(2500);
await A.setArmed(true); fillMode = 'none'; cmds.length = 0; await A.maybeTrade([mk()], 100); await sleep(13000);
assert.ok(cmds.some((x) => x.startsWith('CLOSEPOSITION')) && !cmds.some((x) => /STOP/.test(x)) && A.isArmed() === false); ok('unconfirmed fill: closed, no orphan protection, disarmed');
// worst-case limit blocks a trade whose potential loss would pass the daily limit
{ fs.writeFileSync(path.join(out, 'MNQ 03-27_Sim101_position.txt'), 'FLAT;0;0'); await sleep(2500); await A.setArmed(true); fillMode = 'ok'; cmds.length = 0; A.setBrokerConfig({ maxDailyLoss: 100 }); await A.maybeTrade([mk()], 100); await sleep(3000); assert.equal(cmds.filter((x) => x.startsWith('PLACE')).length, 0); ok('worst-case daily loss limit blocks further trades'); }
c.kill(); nt.close(); web.close(); console.log(`${n} runner checks passed`); process.exit(0);
