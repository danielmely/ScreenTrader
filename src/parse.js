// Parses a webhook body. TradingView sends text/plain, and number formatting in Pine can produce almost-JSON
// (".5", "26575.", NaN), so try strict JSON first and then a small repair.
export function parseWebhookBody(raw) {
  if (raw && typeof raw === 'object') return { body: raw, ok: true, repaired: false };
  const text = String(raw ?? '');
  try { return { body: JSON.parse(text), ok: true, repaired: false }; } catch { /* try repair */ }
  const fixed = text
    // Continuous futures: syminfo.tickerid comes out as ={"settlement-as-close":true,"symbol":"CME_MINI:MNQ1!"} (quotes inside a string)
    .replace(/"symbol"\s*:\s*"=\{[^}]*?"symbol"\s*:\s*"([^"]+)"[^}]*\}"/, '"symbol":"$1"')
    .replace(/(:\s*-?)\.(\d)/g, '$10.$2')
    .replace(/(\d)\.(?=\s*[,}])/g, '$1')
    .replace(/:\s*-?(NaN|Infinity)/g, ':null');
  try { return { body: JSON.parse(fixed), ok: true, repaired: true }; } catch { /* give up */ }
  return { body: { note: text.slice(0, 200) }, ok: false, repaired: false };
}

// Safe-to-log version of a raw body: the secret value is masked.
export const redact = (raw) => String(raw ?? '').replace(/("secret"\s*:\s*")[^"]*(")/g, '$1***$2').slice(0, 400);
