// Saved paper bots (the "Bot tester" page): each one is its own paper account with its own rules, file and results.
// The original single paper account lives on as bot "main" and only shows up while it has trades.
import crypto from 'node:crypto';
import { load, save } from './store.js';
import { createPaperBot, mainBot } from './paperbot.js';

const MAX_BOTS = 12;
const reg = load('bots.json', { bots: [] }); // [{ id, name, created }]
const live = new Map();
const bot = (id) => { if (id === 'main') return mainBot; if (!reg.bots.some((b) => b.id === id)) return null; if (!live.has(id)) live.set(id, createPaperBot(`bot-${id}.json`)); return live.get(id); };
const persist = () => save('bots.json', reg);

export function listBots() {
  const out = [];
  if (mainBot.hasTrades()) out.push({ id: 'main', name: 'First bot', created: 0, legacy: true, stats: slim(mainBot.stats()) });
  for (const b of reg.bots) out.push({ id: b.id, name: b.name, created: b.created, stats: slim(bot(b.id).stats()) });
  return out;
}
const slim = (s) => ({ config: s.config, closed: s.closed, open: s.open, wins: s.wins, winRate: s.winRate, balance: s.balance, startBalance: s.startBalance, net: s.net, today: s.today, skipped: s.skipped, maxDrawdown: s.maxDrawdown, profitFactor: s.profitFactor, avgR: s.avgR });
export function getBotStats(id) { const b = bot(id); return b ? b.stats() : null; }
export async function resolveBot(id) { const b = bot(id); if (b) await b.resolve(); }
export function createBot(name, cfg = {}) {
  if (reg.bots.length >= MAX_BOTS) throw new Error(`You can save up to ${MAX_BOTS} bots. Delete one first.`);
  const id = crypto.randomBytes(4).toString('hex');
  const nm = String(name || '').trim().slice(0, 40) || `Bot ${reg.bots.length + 1}`;
  reg.bots.push({ id, name: nm, created: Date.now() }); persist();
  const b = bot(id); b.setConfig({ ...cfg, name: nm, enabled: true });
  return id;
}
export function updateBot(id, cfg) { const b = bot(id); if (!b) return false; b.setConfig(cfg); if (typeof cfg.name === 'string' && cfg.name.trim()) { const r = reg.bots.find((x) => x.id === id); if (r) { r.name = cfg.name.trim().slice(0, 40); persist(); } } return true; }
export function resetBot(id) { const b = bot(id); if (!b) return false; b.reset(); return true; }
export function deleteBot(id) { const i = reg.bots.findIndex((b) => b.id === id); if (i < 0) return false; reg.bots.splice(i, 1); live.delete(id); persist(); save(`bot-${id}.json`, { deleted: true }); return true; }
// What the background scan has to cover: the markets and timeframes of every bot that is switched on (empty = all).
export function activeBots() { const a = reg.bots.map((b) => bot(b.id)).filter((b) => b.config().enabled); if (mainBot.hasTrades() && mainBot.config().enabled) a.push(mainBot); return a; }
export function botScope() {
  const bs = activeBots(); if (!bs.length) return null;
  const mk = new Set(), tf = new Set(); let allM = false, allT = false;
  for (const b of bs) { const c = b.config(); if (c.markets.length) c.markets.forEach((x) => mk.add(x)); else allM = true; if (c.tfs.length) c.tfs.forEach((x) => tf.add(x)); else allT = true; }
  return { markets: allM ? [] : [...mk], tfs: allT ? [] : [...tf] };
}
// Start fresh: every saved bot, the old paper account and all their results are erased.
export function wipeAllBots() { for (const b of [...reg.bots]) deleteBot(b.id); mainBot.wipe(); }
