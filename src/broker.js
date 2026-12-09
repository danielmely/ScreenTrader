// Tradovate API client (AMP Futures accounts that trade on the Tradovate platform use this API).
// Credentials come only from server environment variables, never from the browser:
//   TRADOVATE_USERNAME, TRADOVATE_PASSWORD, TRADOVATE_CID, TRADOVATE_SECRET (API key), TRADOVATE_ENV = live | demo
// Optional: TRADOVATE_APP_ID, TRADOVATE_DEVICE_ID, TRADOVATE_ACCOUNT (account name), TRADOVATE_BASE (test override).
import crypto from 'node:crypto';

export const brokerConfigured = () => !!(process.env.TRADOVATE_USERNAME && process.env.TRADOVATE_PASSWORD && process.env.TRADOVATE_CID && process.env.TRADOVATE_SECRET);
export const brokerEnv = () => (String(process.env.TRADOVATE_ENV || 'live').toLowerCase() === 'demo' ? 'demo' : 'live');
const base = () => process.env.TRADOVATE_BASE || `https://${brokerEnv()}.tradovateapi.com/v1`;

// Futures contracts the bot may trade. Point values are dollars per 1.0 of price movement.
export const CONTRACTS = {
  'NQ=F': { root: 'MNQ', tick: 0.25, pointValue: 2 },
  'ES=F': { root: 'MES', tick: 0.25, pointValue: 5 },
  'EURUSD=X': { root: 'M6E', tick: 0.0001, pointValue: 12500 },
};

let tok = null; // { token, exp }
let acct = null;
const contractCache = new Map();
export let lastBrokerError = '';

async function raw(method, path, body, auth = true) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (auth) headers.Authorization = `Bearer ${await token()}`;
  const res = await fetch(`${base()}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  const text = await res.text();
  let j; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 200) }; }
  if (!res.ok) throw new Error(`Tradovate ${res.status} on ${path}: ${(j && (j.errorText || j.message || j.raw)) || 'error'}`);
  return j;
}

async function token() {
  if (tok && Date.now() < tok.exp - 5 * 60000) return tok.token;
  const deviceId = process.env.TRADOVATE_DEVICE_ID || crypto.createHash('sha1').update(String(process.env.TRADOVATE_USERNAME)).digest('hex').slice(0, 32);
  const j = await raw('POST', '/auth/accesstokenrequest', {
    name: process.env.TRADOVATE_USERNAME, password: process.env.TRADOVATE_PASSWORD,
    appId: process.env.TRADOVATE_APP_ID || 'ScreenTrader', appVersion: '1.0',
    cid: Number(process.env.TRADOVATE_CID), sec: process.env.TRADOVATE_SECRET, deviceId,
  }, false);
  if (j['p-ticket'] || j['p-captcha']) throw new Error('Tradovate asked for extra verification (device approval or captcha). Approve the new device from the email Tradovate sent, then try again in a few minutes.');
  if (!j.accessToken) throw new Error(`Tradovate login failed: ${j.errorText || 'no token'}`);
  tok = { token: j.accessToken, exp: j.expirationTime ? Date.parse(j.expirationTime) : Date.now() + 70 * 60000 };
  return tok.token;
}

export async function api(method, path, body) {
  try {
    const out = await raw(method, path, body);
    lastBrokerError = '';
    return out;
  } catch (e) { lastBrokerError = e.message; throw e; }
}

export async function account() {
  if (acct) return acct;
  const list = await api('GET', '/account/list');
  const want = String(process.env.TRADOVATE_ACCOUNT || '').trim();
  const a = (want ? list.find((x) => x.name === want) : list.find((x) => x.active !== false)) || list[0];
  if (!a) throw new Error('No Tradovate account found on this login.');
  acct = { id: a.id, name: a.name };
  return acct;
}

const MONTHS = 'FGHJKMNQUVXZ';
// Front month contract for a root like MNQ: the soonest expiry that is still at least 3 days away (avoids expiry week).
export async function frontMonth(root) {
  const hit = contractCache.get(root);
  if (hit && Date.now() < hit.until) return hit.name;
  const list = await api('GET', `/contract/suggest?t=${root}&l=12`);
  const re = new RegExp(`^${root}[${MONTHS}]\\d{1,2}$`);
  const cands = [];
  for (const c of list) {
    if (!re.test(c.name)) continue;
    let exp = null;
    if (c.contractMaturityId) { try { exp = Date.parse((await api('GET', `/contractMaturity/item?id=${c.contractMaturityId}`)).expirationDate); } catch {} }
    cands.push({ name: c.name, id: c.id, exp });
  }
  const ok = cands.filter((c) => c.exp && c.exp > Date.now() + 3 * 86400000).sort((a, b) => a.exp - b.exp);
  if (!ok.length) throw new Error(`Could not find a current ${root} contract on Tradovate.`);
  contractCache.set(root, { name: ok[0].name, id: ok[0].id, until: Date.now() + 3600000 });
  return ok[0].name;
}
export const contractIdFor = (name) => [...contractCache.values()].find((c) => c.name === name)?.id;

export const roundTick = (x, tick) => Math.round(Math.round(x / tick) * tick * 1e6) / 1e6;

export async function openPositions() {
  const a = await account();
  const list = await api('GET', '/position/list');
  return list.filter((p) => p.accountId === a.id && Number(p.netPos) !== 0);
}
export async function workingOrders() {
  const a = await account();
  const list = await api('GET', '/order/list');
  return list.filter((o) => o.accountId === a.id && ['Working', 'Pending', 'PendingNew', 'Accepted'].includes(o.ordStatus));
}

// Realized plus open profit and loss today, in dollars. Returns null if Tradovate does not report it.
export async function todaysPnl() {
  const a = await account();
  const s = await api('POST', '/cashBalance/getcashbalancesnapshot', { accountId: a.id });
  const r = Number(s.realizedPnL ?? s.realizedPnl), o = Number(s.openPnL ?? s.openPnl ?? 0);
  return Number.isFinite(r) ? r + (Number.isFinite(o) ? o : 0) : null;
}

async function fillPrice(orderId) {
  for (let i = 0; i < 12; i++) {
    const fills = (await api('GET', '/fill/list')).filter((f) => f.orderId === orderId);
    if (fills.length) {
      const q = fills.reduce((s, f) => s + f.qty, 0);
      return fills.reduce((s, f) => s + f.price * f.qty, 0) / q;
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  return null;
}

export async function flattenAll() {
  const a = await account();
  const out = { cancelled: 0, closed: 0 };
  for (const o of await workingOrders()) { try { await api('POST', '/order/cancelorder', { orderId: o.id }); out.cancelled++; } catch {} }
  for (const p of await openPositions()) { await api('POST', '/order/liquidateposition', { accountId: a.id, contractId: p.contractId, admin: false }); out.closed++; }
  return out;
}

// Market entry, then a stop and a profit target measured from the real fill price (so a delayed data price can never
// misplace them). If the protective orders cannot be placed, the position is closed straight away.
export async function enterWithBracket({ symbol, dir, qty, riskPts, rewardPts }) {
  const spec = CONTRACTS[symbol];
  if (!spec) throw new Error(`No futures contract mapped for ${symbol}`);
  const a = await account();
  const name = await frontMonth(spec.root);
  const buy = dir === 'long';
  const entry = await api('POST', '/order/placeorder', { accountSpec: a.name, accountId: a.id, action: buy ? 'Buy' : 'Sell', symbol: name, orderQty: qty, orderType: 'Market', isAutomated: true });
  if (!entry.orderId) throw new Error(`Entry not accepted: ${entry.failureText || entry.failureReason || 'unknown'}`);
  const fill = await fillPrice(entry.orderId);
  if (fill == null) { await flattenAll().catch(() => {}); throw new Error('Entry did not report a fill in time, flattened to be safe.'); }
  const stop = roundTick(buy ? fill - riskPts : fill + riskPts, spec.tick);
  const target = roundTick(buy ? fill + rewardPts : fill - rewardPts, spec.tick);
  try {
    const oco = await api('POST', '/order/placeoco', {
      accountSpec: a.name, accountId: a.id, action: buy ? 'Sell' : 'Buy', symbol: name, orderQty: qty, orderType: 'Limit', price: target, isAutomated: true,
      other: { action: buy ? 'Sell' : 'Buy', orderType: 'Stop', stopPrice: stop },
    });
    if (!oco.orderId) throw new Error(oco.failureText || 'bracket rejected');
  } catch (e) {
    await flattenAll().catch(() => {});
    throw new Error(`Entered ${name} but could not place the stop and target (${e.message}), so the position was closed.`);
  }
  return { contract: name, fill, stop, target, qty };
}
