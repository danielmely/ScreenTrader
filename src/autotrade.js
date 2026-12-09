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
  if (on && !brokerConfigured()) throw new Error('Broker login is not set up on the server yet.');
  armed = !!on;
  tell(armed ? `ARMED (${brokerEnv().toUpperCase()} account). Confirmed signals will place real orders. Max ${cfg.maxContracts} contract(s), ${cfg.maxTrades} trades and $${cfg.maxDailyLoss} loss per day.` : 'Disarmed. No new orders will be placed.');
}

export async function status() {
  roll();
  const out = { configured: brokerConfigured(), env: brokerEnv(), armed, config: cfg, tradesToday: state.trades.length, trades: state.trades.slice(-10).reverse(), log, lastError: lastBrokerError || null };
  return out;
}

// Check the connection without placing anything.
export async function testConnection() {
  const a = await account();
  const pos = await openPositions();
  let pnl = null; try { pnl = await todaysPnl(); } catch {}
  return { account: a.name, env: brokerEnv(), openPositions: pos.length, todaysPnl: pnl };
}

export async function flattenNow(reason = 'Flatten pressed') {
  armed = false;
  const r = await flattenAll();
  await tell(`${reason}. Disarmed, cancelled ${r.cancelled} order(s), closed ${r.closed} position(s).`);
  return r;
}

// Called every 30 seconds while armed: stop everything if the day's loss limit is hit.
export async function guardTick() {
  if (!armed) return;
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
