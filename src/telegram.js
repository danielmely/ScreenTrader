// Optional Telegram alerts. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID to turn on.
export const telegramEnabled = () => !!(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);

export async function sendTelegram(text) {
  if (!telegramEnabled()) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10000),
    });
    return res.ok;
  } catch (e) {
    console.error('telegram:', e.message);
    return false;
  }
}

export function formatSetup(s) {
  const f = (x) => (Math.abs(x) >= 100 ? x.toFixed(2) : x.toFixed(5));
  const head = s.status === 'CONFIRMED' ? 'SIGNAL PRINTED' : 'SETUP, WAITING FOR SIGNAL CANDLE';
  return [
    `${head}: ${s.dir.toUpperCase()} ${s.name} (${s.tf})`,
    s.label,
    `Entry ${f(s.entry)} | Stop ${f(s.stop)} | Target ${f(s.target)} | RR ${s.rr.toFixed(1)}`,
    s.status === 'WAITING' ? s.signal.text : 'Enter on the next candle open.',
    s.stats?.with?.n ? `History with signal: ${(s.stats.with.winRate * 100).toFixed(0)}% win over ${s.stats.with.n} trades` : 'Not enough history for this setup yet',
    'Paper trade first. Not financial advice.',
  ].join('\n');
}
