/**
 * Shared MCP HTTP retry policy (SDK parity — remediation Wave 3).
 */

const RETRYABLE = new Set([429, 502, 503, 504]);

function retry500Enabled() {
  const v = String(process.env.AGENTSTACK_MCP_RETRY_500 || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

export function isRetryableMcpHttpStatus(status) {
  const n = Number(status);
  if (RETRYABLE.has(n)) return true;
  if (n === 500 && retry500Enabled()) return true;
  return false;
}

export function retryDelayMs(res, attempt) {
  const raw = res?.headers?.get?.('Retry-After');
  if (raw) {
    const sec = Number(raw);
    if (Number.isFinite(sec) && sec >= 0) return Math.min(sec * 1000, 60_000);
  }
  return Math.min(1000 * 2 ** attempt, 8000);
}

export async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}
