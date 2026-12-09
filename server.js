import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MARKETS, TIMEFRAMES } from './src/markets.js';
import { setMinRR } from './src/setups.js';
import { providerName } from './src/providers.js';
import { scan } from './src/scanner.js';
import { addAlert, listAlerts } from './src/tv.js';
import { addBar, feedStatus } from './src/feed.js';
import { getFollow } from './src/follow.js';
import { parseWebhookBody, redact } from './src/parse.js';
import { take, resolveAll, remove, clearAll as clearPaperTrades } from './src/paper.js';
import { load, save } from './src/store.js';
import { brokerConfigured } from './src/broker.js';
import { status as brokerStatus, brokerConfig, setBrokerConfig, setArmed, testConnection, flattenNow, maybeTrade, runnerPoll, runnerReport, route } from './src/autotrade.js';
import { runBacktest } from './src/backtestbot.js';
import { findStrategies } from './src/strategyfinder.js';
import { findFilters } from './src/filterfinder.js';
import { paperBotConfig, paperBotTick, paperBotStats, setPaperBotConfig, resetPaperBot, resolvePaperBot } from './src/paperbot.js';
import { createPaperBot } from './src/paperbot.js';
import { listBots, wipeAllBots, getBotStats, resolveBot, createBot, updateBot, resetBot, deleteBot, activeBots, botScope } from './src/bots.js';
import { PRESETS } from './src/presets.js';
import { SETUP_LABELS } from './src/setups.js';
import { sendTelegram, telegramEnabled, formatSetup, lastTelegramError } from './src/telegram.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || '';

app.disable('x-powered-by');
app.use(express.json({ limit: '10kb' }));
app.use(express.text({ type: ['text/*'], limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

let lastScan = null;

const csv = (v) => (v ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : []);

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

app.get('/health', (_req, res) => res.json({ ok: true }));

app.get('/api/config', (_req, res) => {
  res.json({
    provider: providerName(),
    demo: providerName() === 'demo',
    markets: MARKETS,
    timeframes: Object.keys(TIMEFRAMES),
    webhookPath: '/webhook/tradingview',
    webhookReady: !!WEBHOOK_SECRET,
    telegram: telegramEnabled(),
  });
});

// Saved trade settings. The app re-sends its saved copy on load when the server has none (a redeploy can wipe the file).
// markets / tfs limit the background scan that feeds Telegram, so alerts follow what you picked in the app.
const stored = load('settings.json', null);
const settings = { minRR: 1.5, markets: null, tfs: null, risk: 100, follow: true, auto: true, fee: 1, slipTicks: 1, leverage: {}, ...(stored || {}) };
setMinRR(settings.minRR);
const knownSyms = new Set(MARKETS.map((m) => m.symbol)), knownTfs = new Set(Object.keys(TIMEFRAMES));
const applyRR = (r) => {
  const setups = r.setups.filter((x) => x.rr >= settings.minRR);
  return { ...r, setups, best: setups[0] || null, hiddenRR: r.setups.length - setups.length };
};
app.get('/api/settings', (_req, res) => { const { __touched, ...out } = settings; res.json({ ...out, saved: !!stored || __touched === true }); });
app.post('/api/settings', (req, res) => {
  const b = req.body || {};
  if ('minRR' in b) {
    const v = Number(b.minRR);
    if (!Number.isFinite(v) || v < 1 || v > 10) return res.status(400).json({ error: 'minRR must be between 1 and 10' });
    settings.minRR = Math.round(v * 10) / 10;
    setMinRR(settings.minRR);
  }
  if (Array.isArray(b.markets)) settings.markets = b.markets.filter((x) => knownSyms.has(x));
  if (Array.isArray(b.tfs)) settings.tfs = b.tfs.filter((x) => knownTfs.has(x));
  if ('risk' in b && Number(b.risk) > 0) settings.risk = Math.min(1e7, Number(b.risk));
  if ('fee' in b && Number.isFinite(Number(b.fee)) && Number(b.fee) >= 0 && Number(b.fee) <= 50) settings.fee = Number(b.fee);
  if ('slipTicks' in b && Number.isFinite(Number(b.slipTicks)) && Number(b.slipTicks) >= 0 && Number(b.slipTicks) <= 20) settings.slipTicks = Math.round(Number(b.slipTicks));
  if (b.leverage && typeof b.leverage === 'object') { const lv = {}; for (const [k, v] of Object.entries(b.leverage)) { const n = Number(v); if (knownSyms.has(k) && Number.isFinite(n) && n >= 0 && n <= 1000) lv[k] = Math.round(n * 10) / 10; } settings.leverage = lv; }
  if ('follow' in b) settings.follow = !!b.follow;
  if ('auto' in b) settings.auto = !!b.auto;
  settings.__touched = true;
  const { __touched, ...toSave } = settings;
  save('settings.json', toSave);
  res.json({ ...toSave, saved: true });
});

app.get('/api/scan', async (req, res) => {
  try {
    const result = await scan(csv(req.query.markets), csv(req.query.tfs), { force: req.query.refresh === '1' });
    lastScan = result;
    res.json(applyRR(result));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// TradingView alerts -> webhook. Use a JSON body with a "secret" field, because TradingView cannot set headers.
app.post('/webhook/tradingview', async (req, res) => {
  if (!WEBHOOK_SECRET) return res.status(503).json({ error: 'Set WEBHOOK_SECRET on the server first' });
  const parsed = parseWebhookBody(req.body);
  const body = parsed.body && typeof parsed.body === 'object' ? parsed.body : {};
  const given = String(body.secret ?? req.query.secret ?? req.get('x-webhook-secret') ?? '').trim();
  if (!safeEqual(given, WEBHOOK_SECRET)) {
    console.warn(`webhook 401: json=${parsed.ok} repaired=${parsed.repaired} secretLen=${given.length} expectedLen=${WEBHOOK_SECRET.length} body=${redact(req.body)}`);
    return res.status(401).json({ error: 'Bad secret' });
  }
  if (body.type === 'bar') {
    const r = addBar(body);
    return res.status(r.ok ? 200 : 422).json(r);
  }
  const alert = await addAlert(body);
  res.json({ ok: true, matched: !!alert.symbol, side: alert.side, sideSource: alert.sideSource });
});

app.get('/api/alerts', (_req, res) => res.json(listAlerts()));
app.get('/api/follow', (_req, res) => res.json(getFollow()));
app.get('/api/feed', (_req, res) => res.json(feedStatus()));

app.get('/api/paper', async (_req, res) => {
  res.json(await resolveAll());
});

app.post('/api/paper/take', (req, res) => {
  try {
    const setup = lastScan?.setups.find((s) => s.id === req.body?.id);
    if (!setup) return res.status(404).json({ error: 'Setup not in the latest scan. Scan again.' });
    res.json(take(setup, req.body?.riskUsd));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Start fresh: erase all paper results (saved bots, the old paper account, trades you took). Settings, Auto-Trade, TradingView connection and its data stay.
app.post('/api/startfresh', (req, res) => {
  if (req.body?.confirm !== 'start fresh') return res.status(400).json({ error: 'Type start fresh to confirm' });
  wipeAllBots(); clearPaperTrades();
  res.json({ ok: true });
});

app.delete('/api/paper/:id', (req, res) => {
  remove(req.params.id);
  res.json({ ok: true });
});

// ---- Background scan + Telegram ----
// Runs 20 seconds after every candle close (5m and up, so every 5 minutes on the clock), then again 70 seconds later in case a
// feed candle or data arrived late. Sends a Telegram message for every confirmed signal and for waiting setups with a backtest edge.
const notified = new Set(load('tg-sent.json', []));
async function backgroundScan() {
  try {
    // Saved bots run on their own markets and timeframes, whatever is selected in the app.
    const scope = botScope();
    if (scope) {
      const rb = await scan(scope.markets, scope.tfs, { force: true });
      for (const b of activeBots()) { try { await b.tick(rb.setups, settings.risk); } catch (e) { console.error('bot tick:', e.message); } }
    }
    // Only scan what the user selected in the app (an empty selection means nothing to alert on).
    if ((settings.markets && !settings.markets.length) || (settings.tfs && !settings.tfs.length)) return;
    const r0 = await scan(settings.markets || [], settings.tfs || [], { force: true });
    lastScan = r0;
    const r = applyRR(r0);
    await maybeTrade(r.setups, settings.risk);
    const minEv = Number(process.env.NOTIFY_MIN_EV || 0.05);
    let sent = 0;
    for (const s of r.setups) {
      // Every shown setup is sent once per stage (waiting, then again when the signal candle prints).
      // Set NOTIFY_ONLY_EDGE=1 to limit waiting setups to the ones with a proven backtest edge.
      if (process.env.NOTIFY_ONLY_EDGE === '1' && !(s.status === 'CONFIRMED' || (s.edge && s.ev >= minEv))) continue;
      const key = `${s.id}|${s.status}`;
      if (notified.has(key) || sent >= 8) continue;
      if (await sendTelegram(formatSetup(s))) { // only remember it once Telegram accepted it, so a failed send is retried
        sent++;
        notified.add(key);
        if (notified.size > 1000) notified.clear();
        save('tg-sent.json', [...notified]);
      }
    }
  } catch (e) {
    console.error('background scan:', e.message);
  }
}
function scheduleBackground() {
  const step = 300; // seconds: the shortest timeframe we scan
  const now = Date.now() / 1000;
  const next = (Math.floor(now / step) + 1) * step + 20;
  setTimeout(() => {
    backgroundScan();
    setTimeout(backgroundScan, 50000);
    scheduleBackground();
  }, Math.max(1000, (next - now) * 1000));
}
if (process.env.AUTO_SCAN !== '0') {
  scheduleBackground();
  setTimeout(backgroundScan, 5000);
  console.log('Background scan after each candle close, Telegram on');
}


// ---- Bot tester: saved paper bots ----
const botBody = (b = {}) => { const { id, stats, ...cfg } = b; return cfg; };
app.get('/api/bots', (_req, res) => res.json({ bots: listBots(), presets: PRESETS, kinds: SETUP_LABELS }));
app.get('/api/bots/:id', async (req, res) => { await resolveBot(req.params.id); const st = getBotStats(req.params.id); st ? res.json(st) : res.status(404).json({ error: 'No such bot' }); });
app.post('/api/bots', (req, res) => { try { const b = req.body || {}; const id = createBot(b.name, botBody(b.config || {})); res.json({ id, bots: listBots() }); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post('/api/bots/:id/config', (req, res) => { if (!updateBot(req.params.id, req.body || {})) return res.status(404).json({ error: 'No such bot' }); res.json(getBotStats(req.params.id)); });
app.post('/api/bots/:id/reset', (req, res) => { if (!resetBot(req.params.id)) return res.status(404).json({ error: 'No such bot' }); res.json(getBotStats(req.params.id)); });
app.delete('/api/bots/:id', (req, res) => { if (!deleteBot(req.params.id)) return res.status(404).json({ error: 'No such bot' }); res.json({ bots: listBots() }); });

let btBusy = false;
app.post('/api/filterfinder', async (req, res) => {
  if (btBusy) return res.status(429).json({ error: 'A backtest or search is already running.' });
  btBusy = true;
  try { const sk = Array.isArray((req.body || {}).sweep) ? req.body.sweep : null; res.json(await findFilters({ minRR: settings.minRR, fee: settings.fee, slipTicks: settings.slipTicks, sweepKeys: sk, pool: Array.isArray((req.body || {}).pool) ? req.body.pool : null })); }
  catch (e) { res.status(500).json({ error: e.message }); } finally { btBusy = false; }
});
app.post('/api/strategyfinder', async (req, res) => {
  if (btBusy) return res.status(429).json({ error: 'A backtest or search is already running.' });
  btBusy = true;
  try { res.json(await findStrategies({ days: Number((req.body || {}).days) || 365, minRR: settings.minRR, fee: settings.fee, slipTicks: settings.slipTicks })); }
  catch (e) { res.status(500).json({ error: e.message }); } finally { btBusy = false; }
});
app.post('/api/backtest', async (req, res) => {
  if (btBusy) return res.status(429).json({ error: 'A backtest is already running.' });
  btBusy = true;
  try {
    const b = req.body || {};
    if (b.config && typeof b.config === 'object') { // the Bot tester sends its whole draft: test exactly those rules
      const t = createPaperBot('draft', {}, true); t.setConfig(b.config); const c = t.config(), g = brokerConfig();
      return res.json(await runBacktest({ markets: c.markets, tfs: c.tfs, onlyKinds: c.kinds, days: Number(b.days) || 30, riskUsd: c.riskUsd ?? settings.risk, minRR: c.minRR ?? settings.minRR,
        cfg: { maxTrades: c.maxTrades ?? g.maxTrades, maxDailyLoss: c.maxDailyLoss ?? g.maxDailyLoss, maxContracts: c.maxContracts ?? g.maxContracts }, fee: c.commission, slipTicks: c.slipTicks, minOne: c.minOne, required: c.required, combos: c.combos, th: c.th, leverage: c.leverage, startBalance: c.startBalance, maxOpen: c.maxOpen }));
    }
    res.json(await runBacktest({ markets: Array.isArray(b.markets) ? b.markets.filter((x) => knownSyms.has(x)) : settings.markets, tfs: Array.isArray(b.tfs) ? b.tfs.filter((x) => knownTfs.has(x)) : settings.tfs,
      days: Number(b.days) || 30, riskUsd: settings.risk, minRR: settings.minRR, cfg: brokerConfig(), fee: settings.fee, slipTicks: settings.slipTicks, minOne: paperBotConfig().minOne, required: paperBotConfig().required, th: paperBotConfig().th, onlyTfs: paperBotConfig().tfs, leverage: settings.leverage || {}, startBalance: paperBotConfig().startBalance, maxOpen: paperBotConfig().maxOpen }));
  } catch (e) { res.status(500).json({ error: e.message }); } finally { btBusy = false; }
});
app.get('/api/paperbot', async (_req, res) => { await resolvePaperBot(); res.json(paperBotStats()); });
app.post('/api/paperbot/config', (req, res) => { setPaperBotConfig(req.body || {}); res.json(paperBotStats()); });
app.post('/api/paperbot/reset', (_req, res) => { resetPaperBot(); res.json(paperBotStats()); });

// ---- Broker (auto-trade). Every call needs the BROKER_PIN set on the server; without one the whole feature stays off. ----
const pinOk = (req) => !!process.env.BROKER_PIN && safeEqual(req.get('x-pin') || '', process.env.BROKER_PIN);
let pinFails = 0, pinLockUntil = 0;
app.use('/api/broker', (req, res, next) => {
  if (!process.env.BROKER_PIN) return res.status(503).json({ error: 'Add a BROKER_PIN variable on the server first (any private number or word). Auto-trading stays off until it exists.' });
  if (Date.now() < pinLockUntil) return res.status(429).json({ error: 'Too many wrong PINs. Wait a few minutes.' });
  if (!pinOk(req)) { if (++pinFails >= 5) { pinLockUntil = Date.now() + 10 * 60000; pinFails = 0; } return res.status(401).json({ error: 'Wrong PIN.' }); }
  pinFails = 0; next();
});
const fail = (res, e) => res.status(502).json({ error: e.message });
app.get('/api/broker/runner/poll', (req, res) => res.json(runnerPoll(req.query)));
app.post('/api/broker/runner/report', async (req, res) => res.json(await runnerReport(req.body || {})));
app.get('/api/broker/status', async (_req, res) => { try { res.json(await brokerStatus()); } catch (e) { fail(res, e); } });
app.post('/api/broker/config', async (req, res) => { setBrokerConfig(req.body || {}); res.json(await brokerStatus()); });
app.post('/api/broker/test', async (_req, res) => { try { res.json(await testConnection()); } catch (e) { fail(res, e); } });
app.post('/api/broker/arm', async (req, res) => { try { await setArmed(!!req.body?.armed); res.json(await brokerStatus()); } catch (e) { fail(res, e); } });
app.post('/api/broker/flatten', async (_req, res) => { try { await flattenNow('Flatten all pressed in the app'); res.json(await brokerStatus()); } catch (e) { fail(res, e); } });

// Telegram helpers for the app's menu: send a test message, and find the chat id from the bot's latest messages.
let lastTgTest = 0;
app.post('/api/telegram/test', async (_req, res) => {
  if (Date.now() - lastTgTest < 10000) return res.status(429).json({ error: 'Wait a few seconds between tests.' });
  lastTgTest = Date.now();
  if (!telegramEnabled()) return res.status(400).json({ error: 'Telegram is not set up yet. Add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID on the server.' });
  const ok = await sendTelegram('ScreenTrader test: Telegram alerts are working.');
  const err = lastTelegramError || '';
  const hint = /chat not found/i.test(err) ? ' The chat ID is wrong, or you have not sent your bot a message yet: open the bot in Telegram, tap Start, send "hi", then tap Find my chat ID.'
    : /unauthorized|404/i.test(err) ? ' The bot token looks wrong.' : /bot was blocked/i.test(err) ? ' Unblock the bot in Telegram.' : '';
  res.status(ok ? 200 : 502).json(ok ? { ok: true } : { error: `Telegram said: ${err || 'no reply'}.${hint}` });
});
app.get('/api/telegram/chat', async (_req, res) => {
  const token = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!token) return res.status(400).json({ error: 'Add TELEGRAM_BOT_TOKEN on the server first.' });
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/getUpdates`, { signal: AbortSignal.timeout(10000) });
    const j = await r.json();
    if (!j.ok) return res.status(502).json({ error: 'Telegram rejected the bot token.' });
    const chats = new Map();
    for (const u of j.result || []) { const c = (u.message || u.channel_post || u.my_chat_member)?.chat; if (c) chats.set(String(c.id), c.title || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.username || 'chat'); }
    res.json({ chats: [...chats].map(([id, name]) => ({ id, name })) });
  } catch (e) { res.status(502).json({ error: e.message }); }
});

app.listen(PORT, () => console.log(`ScreenTrader on :${PORT} (data: ${providerName()})`));
