import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MARKETS, TIMEFRAMES } from './src/markets.js';
import { providerName } from './src/providers.js';
import { scan } from './src/scanner.js';
import { addAlert, listAlerts } from './src/tv.js';
import { addBar, feedStatus } from './src/feed.js';
import { getFollow } from './src/follow.js';
import { parseWebhookBody, redact } from './src/parse.js';
import { take, resolveAll, remove } from './src/paper.js';
import { sendTelegram, telegramEnabled, formatSetup } from './src/telegram.js';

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

app.get('/api/scan', async (req, res) => {
  try {
    const result = await scan(csv(req.query.markets), csv(req.query.tfs), { force: req.query.refresh === '1' });
    lastScan = result;
    res.json(result);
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

app.delete('/api/paper/:id', (req, res) => {
  remove(req.params.id);
  res.json({ ok: true });
});

// ---- Background scan + Telegram ----
const notified = new Set();
async function backgroundScan() {
  try {
    const r = await scan([], []);
    lastScan = r;
    const minEv = Number(process.env.NOTIFY_MIN_EV || 0.1);
    for (const s of r.setups.slice(0, 5)) {
      if (!s.edge || s.ev < minEv) continue;
      const key = `${s.id}|${s.status}`;
      if (notified.has(key)) continue;
      notified.add(key);
      if (notified.size > 500) notified.clear();
      await sendTelegram(formatSetup(s));
    }
  } catch (e) {
    console.error('background scan:', e.message);
  }
}
if (process.env.AUTO_SCAN !== '0' && telegramEnabled()) {
  const every = Math.max(1, Number(process.env.SCAN_INTERVAL_MIN || 5)) * 60000;
  setInterval(backgroundScan, every);
  setTimeout(backgroundScan, 5000);
  console.log(`Background scan every ${every / 60000} min, Telegram on`);
}

app.listen(PORT, () => console.log(`ScreenTrader on :${PORT} (data: ${providerName()})`));
