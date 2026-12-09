// ScreenTrader PC runner: takes orders from your ScreenTrader server and sends them to NinjaTrader 8 on THIS computer.
// Needs Node 18+ and NinjaTrader 8 open with Tools > Options > Automated trading interface > "AT Interface" ON (port 36973).
//
//   node screentrader-runner.mjs --check                       test the NinjaTrader link and show what NinjaTrader writes
//   node screentrader-runner.mjs --dry                         run without sending anything to NinjaTrader (prints what it would send)
//   node screentrader-runner.mjs                               run against the account in settings (must be a Sim account unless --live)
//   node screentrader-runner.mjs --live                        allow a real or Lucid account
//
// Settings (environment variables or a runner.env file next to this script):
//   ST_SERVER   your ScreenTrader address, for example https://your-app.up.railway.app
//   ST_PIN      the same value as BROKER_PIN on the server
//   NT_ACCOUNT  the NinjaTrader account name, for example Sim101 or your Lucid account name
//   NT_OUTGOING optional, folder NinjaTrader writes position files to (default Documents\NinjaTrader 8\outgoing)
//   NT_PORT     optional, default 36973
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
try {
  for (const line of fs.readFileSync(path.join(here, 'runner.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch {}
const args = new Set(process.argv.slice(2));
const SERVER = String(process.env.ST_SERVER || '').replace(/\/+$/, '');
const PIN = process.env.ST_PIN || '';
const ACCOUNT = process.env.NT_ACCOUNT || '';
const PORT = Number(process.env.NT_PORT || 36973);
const OUT = process.env.NT_OUTGOING || path.join(os.homedir(), 'Documents', 'NinjaTrader 8', 'outgoing');
const DRY = args.has('--dry'), LIVE = args.has('--live');
const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- NinjaTrader link (text commands over a local socket) ----
function send(cmd) {
  log('NT >', cmd);
  if (DRY) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = net.createConnection({ host: '127.0.0.1', port: PORT }, () => { s.write(cmd + '\n', () => { s.end(); resolve(); }); });
    s.setTimeout(5000, () => { s.destroy(); reject(new Error('NinjaTrader did not answer on port ' + PORT)); });
    s.on('error', (e) => reject(new Error(`Cannot reach NinjaTrader on port ${PORT} (${e.code || e.message}). Open NinjaTrader and turn on the AT Interface.`)));
  });
}
// PLACE;ACCOUNT;INSTRUMENT;ACTION;QTY;TYPE;LIMIT;STOP;TIF;OCO;ORDERID;STRATEGY;STRATEGYID
const place = (inst, action, qty, type, limit, stop, oco, id) => send(['PLACE', ACCOUNT, inst, action, qty, type, limit || 0, stop || 0, 'GTC', oco || '', id || '', '', ''].join(';'));
const cancel = (id) => send(['CANCEL', '', '', '', '', '', '', '', '', '', id, '', ''].join(';'));
const closePos = (inst) => send(['CLOSEPOSITION', ACCOUNT, inst, '', '', '', '', '', '', '', '', '', ''].join(';'));

// ---- Position files NinjaTrader writes into its outgoing folder ----
// Expected content: MARKETPOSITION;QUANTITY;AVERAGEPRICE (for example LONG;1;20010.25). Run --check to see what your NinjaTrader writes.
function positions() {
  const out = [];
  let files; try { files = fs.readdirSync(OUT); } catch { return null; }
  for (const f of files) {
    if (!f.includes(ACCOUNT) || /order/i.test(f)) continue;
    let txt; try { txt = fs.readFileSync(path.join(OUT, f), 'utf8').trim(); } catch { continue; }
    const m = txt.split(/\r?\n/)[0].split(';');
    if (!/^(LONG|SHORT|FLAT)$/i.test(m[0] || '')) continue;
    out.push({ file: f, side: m[0].toUpperCase(), qty: Number(m[1] || 0), avg: Number(m[2] || 0), mtime: fs.statSync(path.join(OUT, f)).mtimeMs });
  }
  return out;
}
const isFlat = () => { const p = positions(); return p == null ? null : p.every((x) => x.side === 'FLAT' || !x.qty); };

// ---- Contract name: NinjaTrader style "MNQ 03-27" (quarterly months, rolls about 8 days before the third Friday) ----
function ntInstrument(root, now = new Date()) {
  const third = (y, m) => { const d = new Date(Date.UTC(y, m, 1)); const first = (5 - d.getUTCDay() + 7) % 7; return Date.UTC(y, m, 1 + first + 14); };
  for (const y of [now.getUTCFullYear(), now.getUTCFullYear() + 1]) {
    for (const m of [2, 5, 8, 11]) if (third(y, m) - 8 * 86400000 > now.getTime()) return `${root} ${String(m + 1).padStart(2, '0')}-${String(y).slice(2)}`;
  }
}
const instFor = (root) => process.env['NT_INSTRUMENT_' + root] || ntInstrument(root);

// ---- Server link ----
async function srv(pathAndQuery, body) {
  const r = await fetch(SERVER + '/api/broker/runner' + pathAndQuery, { method: body ? 'POST' : 'GET', headers: { 'x-pin': PIN, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`Server said ${r.status} ${(await r.text()).slice(0, 120)}`);
  return r.json();
}
const rt = (x, tick) => Math.round(Math.round(x / tick) * tick * 1e6) / 1e6;
let open = null; // { inst, ids: [] } of the last trade, so leftovers can be cancelled

async function execute(o) {
  const inst = instFor(o.root); const buy = o.dir === 'long';
  const oco = 'ST' + o.orderId, ids = ['ent' + o.orderId, 'stp' + o.orderId, 'tgt' + o.orderId];
  log(`Order: ${o.dir} ${o.qty} ${inst}  stop ${o.stop}  target ${o.target}`);
  if (positions()?.some((p) => p.side !== 'FLAT' && p.qty)) throw new Error('A position is already open on this account.');
  const t0 = Date.now();
  await place(inst, buy ? 'BUY' : 'SELL', o.qty, 'MARKET', 0, 0, '', ids[0]);
  // Fail closed: we need to see the fill price before placing protection.
  let fill = null;
  if (DRY) fill = o.entry;
  for (let i = 0; i < 20 && fill == null; i++) {
    await sleep(500);
    const p = (positions() || []).find((x) => x.side !== 'FLAT' && x.qty && x.mtime >= t0 - 1000);
    if (p && p.avg) fill = p.avg;
  }
  if (fill == null) { await closePos(inst).catch(() => {}); throw new Error('Could not confirm the fill from NinjaTrader position files, so the position was closed. Run --check and send Claude the output.'); }
  const stop = rt(o.stop, o.tick), target = rt(o.target, o.tick);
  if (buy ? !(stop < fill && fill < target) : !(target < fill && fill < stop)) { await closePos(inst).catch(() => {}); throw new Error(`Price moved past the planned stop or target (filled ${fill}, stop ${stop}, target ${target}), so the position was closed.`); }
  const exit = buy ? 'SELL' : 'BUY';
  await place(inst, exit, o.qty, 'STOP', 0, stop, oco, ids[1]);
  await place(inst, exit, o.qty, 'LIMIT', target, 0, oco, ids[2]);
  open = { inst, ids };
  return { fill, instrument: inst };
}

async function flattenAllNow() {
  for (const root of ['MNQ', 'MES', 'M6E']) await closePos(instFor(root)).catch((e) => log('close:', e.message));
  if (open) for (const id of open.ids) await cancel(id).catch(() => {});
  open = null;
}

async function main() {
  if (args.has('--check')) {
    log('Checking NinjaTrader link...');
    try { await send(['CANCEL', '', '', '', '', '', '', '', '', '', 'st-check', '', ''].join(';')); log('OK: connected to NinjaTrader on port', PORT); } catch (e) { log('FAIL:', e.message); }
    log('Outgoing folder:', OUT);
    try { const f = fs.readdirSync(OUT); log(f.length ? 'Files in it:' : 'Folder exists but is empty (trade once on Sim, then run --check again).'); for (const x of f.slice(0, 40)) { let t = ''; try { t = fs.readFileSync(path.join(OUT, x), 'utf8').trim().split(/\r?\n/)[0]; } catch {} log('  ', x, '=>', t); } } catch { log('FAIL: that folder does not exist. Set NT_OUTGOING to the right folder.'); }
    log('Next contract name:', instFor('MNQ'), '(must match what NinjaTrader shows for Micro E-mini Nasdaq)');
    return;
  }
  if (!SERVER || !PIN || !ACCOUNT) { console.error('Set ST_SERVER, ST_PIN and NT_ACCOUNT (environment variables or a runner.env file).'); process.exit(1); }
  if (!LIVE && !/^sim/i.test(ACCOUNT)) { console.error(`NT_ACCOUNT is "${ACCOUNT}", which is not a Sim account. Test on Sim101 first, or add --live to allow a real or Lucid account.`); process.exit(1); }
  if (positions() === null) { console.error('Cannot read NinjaTrader\'s outgoing folder:', OUT, '\nSet NT_OUTGOING, or run --check.'); process.exit(1); }
  log(`Runner started for account ${ACCOUNT}${DRY ? ' (DRY RUN, nothing is sent)' : ''}${LIVE ? ' (LIVE allowed)' : ''}. Server ${SERVER}`);
  let busy = false;
  for (;;) {
    try {
      const flat = isFlat();
      const r = await srv(`/poll?flat=${flat === false ? 0 : 1}&account=${encodeURIComponent(ACCOUNT)}&mode=${LIVE ? 'live' : 'sim'}`);
      if (r.flatten) { log('Flatten requested'); await flattenAllNow(); }
      if (r.order && !busy) {
        busy = true;
        try { const res = await execute(r.order); await srv('/report', { orderId: r.order.orderId, ok: true, ...res }); log('Done:', res); }
        catch (e) { log('ORDER FAILED:', e.message); await srv('/report', { orderId: r.order.orderId, ok: false, error: e.message }).catch(() => {}); }
        busy = false;
      }
      if (open && flat) { for (const id of open.ids) await cancel(id).catch(() => {}); open = null; }
    } catch (e) { log('loop:', e.message); }
    await sleep(2000);
  }
}
main();
