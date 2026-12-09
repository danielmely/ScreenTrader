// Auto-trader: places a real bracket order for a CONFIRMED signal candle, with hard safety limits.
// Armed state is held in memory only, so a restart or redeploy always comes back disarmed.
import { load, save } from './store.js';
import { brokerConfigured, brokerEnv, CONTRACTS, enterWithBracket, openPositions, workingOrders, todaysPnl, flattenAll, account, lastBrokerError } from './broker.js';
import { sendTelegram } from './telegram.js';

const cfg = { maxContracts: 1, maxDailyLoss: 200, maxTrades: 2, ...(load('broker.json', null) || {}) };
const state = load('autotrade-state.json', { day: '', trades: [], placed: [] });
let armed = false;
let log = []; // recent messages shown in the app
let busy = false;
// Route: 'tradovate' = this server talks to Tradovate directly; 'runner' = a program on the user's own PC picks orders up and sends them to NinjaTrader.
export const route = () => process.env.TRADE_ROUTE || (brokerConfigured() ? 'tradovate' : 'runner');
const runner = { lastSeen: 0, flat: null, account: null, mode: null, pending: null, flatten: false };

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
function roll() { if (state.day !== today()) { state.day = today(); state.trades = []; state.placed = []; persist(); } }
const persist = () => save('autotrade-state.json', state);
const note = (m) => { log.unshift({ at: Date.now(), m }); log = log.slice(0, 30); console.log('autotrade:', m); };
const tell = (m) => { note(m); return sendTelegram(`AUTO-TRADE: ${m}`); };

export function brokerConfig() { return { ...cfg }; }
export function setBrokerConfig(b) {
  const n = (v, lo, hi) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null; };
  const mc = n(b.maxContracts, 1, 20), dl = n(b.maxDailyLoss, 1, 1e6), mt = n(b.maxTrades, 1, 50);
  if (mc != null) cfg.maxContracts = Math.round(mc);
  if (dl != null) cfg.maxDailyLoss = dl;
  if (mt != null) cfg.maxTrades = Math.round(mt);
  save('broker.json', cfg);
}
export const isArmed = () => armed;
export async function setArmed(on) {
  if (on && route() === 'tradovate' && !brokerConfigured()) throw new Error('Broker login is not set up on the server yet.');
  if (on && route() === 'runner' && Date.now() - runner.lastSeen > 60000) throw new Error('The runner on your PC is not connected. Start it first, then arm.');
  armed = !!on;
  tell(armed ? `ARMED (${route() === 'runner' ? 'via your PC runner' : brokerEnv().toUpperCase() + ' account'}). Confirmed signals will place real orders. Max ${cfg.maxContracts} contract(s), ${cfg.maxTrades} trades and $${cfg.maxDailyLoss} loss per day.` : 'Disarmed. No new orders will be placed.');
}

export async function status() {
  roll();
  const out = { route: route(), runner: { connected: Date.now() - runner.lastSeen < 60000, lastSeen: runner.lastSeen, flat: runner.flat, account: runner.account, mode: runner.mode }, configured: route() === 'runner' ? true : brokerConfigured(), env: route() === 'runner' ? (runner.mode || 'runner') : brokerEnv(), armed, config: cfg, tradesToday: state.trades.length, trades: state.trades.slice(-10).reverse(), log, lastError: lastBrokerError || null };
  return out;
}

// Check the connection without placing anything.
export async function testConnection() {
  if (route() === 'runner') {
    const ago = runner.lastSeen ? Math.round((Date.now() - runner.lastSeen) / 1000) : null;
    if (ago == null || ago > 60) throw new Error('The runner on your PC has not checked in. Start it and try again.');
    return { account: runner.account || '(runner)', env: `runner, ${runner.mode || 'unknown mode'}`, openPositions: runner.flat === false ? 1 : 0, todaysPnl: null };
  }
  const a = await account();
  const pos = await openPositions();
  let pnl = null; try { pnl = await todaysPnl(); } catch {}
  return { account: a.name, env: brokerEnv(), openPositions: pos.length, todaysPnl: pnl };
}

export async function flattenNow(reason = 'Flatten pressed') {
  armed = false;
  if (route() === 'runner') { runner.flatten = true; runner.pending = null; await tell(`${reason}. Disarmed. The runner on your PC will close everything on its next check (within a few seconds).`); return { cancelled: 0, closed: 0 }; }
  const r = await flattenAll();
  await tell(`${reason}. Disarmed, cancelled ${r.cancelled} order(s), closed ${r.closed} position(s).`);
  return r;
}

// Called every 30 seconds while armed: stop everything if the day's loss limit is hit.
export async function guardTick() {
  if (!armed || route() === 'runner') return;
  try {
    const pnl = await todaysPnl();
    if (pnl != null && pnl <= -cfg.maxDailyLoss) await flattenNow(`Daily loss limit of $${cfg.maxDailyLoss} reached (today ${pnl.toFixed(0)})`);
  } catch (e) { note(`guard check failed: ${e.message}`); }
}
setInterval(guardTick, 30000).unref();

// setups = scan results already filtered for min reward:risk; riskUsd = the user's risk-per-trade setting.
export async function maybeTrade(setups, riskUsd, now = Date.now()) {
  if (!armed || busy) return;
  roll();
  busy = true;
  try {
    for (const s of setups) {
      if (s.status !== 'CONFIRMED' || state.placed.includes(s.id)) continue;
      // The signal candle must have closed in the last 2 minutes. Delayed data fails this, so a stale price can never trade.
      const age = now - s.signal.closesAt;
      if (age < -5000 || age > 120000) continue;
      const spec = CONTRACTS[s.symbol];
      if (!spec) continue;
      state.placed.push(s.id); persist(); // never try the same setup twice
      if (state.trades.length >= cfg.maxTrades) { note(`Skipped ${s.name} ${s.tf}: ${cfg.maxTrades} trades already today.`); break; }
      if (route() === 'runner') {
        if (Date.now() - runner.lastSeen > 30000) { note(`Skipped ${s.name} ${s.tf}: the PC runner is not connected.`); break; }
        if (runner.pending || runner.flat === false) { note(`Skipped ${s.name} ${s.tf}: a position or order is already open.`); break; }
        // The runner cannot see profit and loss, so the daily loss limit is enforced as a worst case: every trade today counted as a full loss.
        if ((state.trades.length + 1) * riskUsd > cfg.maxDailyLoss) { note(`Skipped ${s.name} ${s.tf}: another trade could take worst-case losses past your $${cfg.maxDailyLoss} daily limit (${state.trades.length} trade(s) today at $${riskUsd} risk each).`); break; }
        const rp = Math.abs(s.entry - s.stop), rw = Math.abs(s.target - s.entry);
        const q = Math.min(cfg.maxContracts, Math.floor(riskUsd / (rp * spec.pointValue)));
        if (!(rp > 0) || q < 1) { note(`Skipped ${s.name} ${s.tf}: even one contract risks more than your $${riskUsd} per trade (stop is ${rp.toFixed(2)} points).`); continue; }
        runner.pending = { orderId: `${Date.now()}`, setupId: s.id, symbol: s.symbol, root: spec.root, tick: spec.tick, dir: s.dir, qty: q, stop: s.stop, target: s.target, entry: s.entry, name: s.name, tf: s.tf, label: s.label, createdAt: now, sent: false };
        note(`Queued ${s.dir} ${q} ${spec.root} for the PC runner.`);
        break;
      }
      const pnl = await todaysPnl().catch(() => null);
      if (pnl != null && pnl <= -cfg.maxDailyLoss) { await flattenNow(`Daily loss limit reached (today ${pnl.toFixed(0)})`); break; }
      if ((await openPositions()).length || (await workingOrders()).length) { note(`Skipped ${s.name} ${s.tf}: a position or order is already open.`); break; }
      const riskPts = Math.abs(s.entry - s.stop), rewardPts = Math.abs(s.target - s.entry);
      const qty = Math.min(cfg.maxContracts, Math.floor(riskUsd / (riskPts * spec.pointValue)));
      if (!(riskPts > 0) || qty < 1) { note(`Skipped ${s.name} ${s.tf}: even one contract risks more than your $${riskUsd} per trade (stop is ${riskPts.toFixed(2)} points).`); continue; }
      try {
        const r = await enterWithBracket({ symbol: s.symbol, dir: s.dir, qty, riskPts, rewardPts });
        state.trades.push({ at: now, id: s.id, name: s.name, tf: s.tf, dir: s.dir, qty, contract: r.contract, fill: r.fill, stop: r.stop, target: r.target });
        persist();
        await tell(`${s.dir.toUpperCase()} ${qty} ${r.contract} filled at ${r.fill}. Stop ${r.stop}, target ${r.target}. Setup: ${s.label} (${s.tf}).`);
      } catch (e) {
        armed = false;
        await tell(`Order problem, disarmed: ${e.message}`);
      }
      break; // one new trade per scan
    }
  } catch (e) {
    armed = false;
    await tell(`Auto-trade error, disarmed: ${e.message}`);
  } finally { busy = false; }
}

// ---- PC runner endpoints (the runner program polls these) ----
export function runnerPoll({ flat, account, mode }) {
  runner.lastSeen = Date.now();
  if (flat !== undefined) runner.flat = flat === '1' || flat === true;
  if (account) runner.account = String(account).slice(0, 40);
  if (mode) runner.mode = String(mode).slice(0, 20);
  const out = { armed, config: cfg, flatten: false, order: null };
  if (runner.flatten) { out.flatten = true; runner.flatten = false; }
  const p = runner.pending;
  if (p && !p.sent) {
    if (!armed || Date.now() - p.createdAt > 90000) { note(`Dropped queued order for ${p.root}: ${armed ? 'it waited too long' : 'disarmed'}.`); runner.pending = null; }
    else { p.sent = true; out.order = p; }
  }
  return out;
}
export async function runnerReport(b) {
  const p = runner.pending;
  if (!p || String(b.orderId) !== p.orderId) return { ok: false };
  runner.pending = null;
  if (b.ok) {
    state.trades.push({ at: Date.now(), id: p.setupId, name: p.name, tf: p.tf, dir: p.dir, qty: p.qty, contract: b.instrument || p.root, fill: b.fill ?? null, stop: p.stop, target: p.target });
    persist();
    await tell(`${p.dir.toUpperCase()} ${p.qty} ${b.instrument || p.root} sent to NinjaTrader${b.fill != null ? ` and filled at ${b.fill}` : ''}. Stop ${p.stop}, target ${p.target}. Setup: ${p.label} (${p.tf}).`);
  } else {
    armed = false;
    await tell(`Runner problem, disarmed: ${String(b.error || 'unknown').slice(0, 300)}`);
  }
  return { ok: true };
}
