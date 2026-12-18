/**
 * Shared MCP HTTP retry policy (SDK parity — remediation Wave 3).
 */

const RETRYABLE_WRITE = new Set([429, 503]);
const RETRYABLE_READ = new Set([429, 502, 503, 504]);

export function isRetryableMcpHttpStatus(status, { readOnly = false } = {}) {
  return (readOnly ? RETRYABLE_READ : RETRYABLE_WRITE).has(Number(status));
}

export function retryDelayMs(res, attempt) {
  const raw = res?.headers?.get?.('Retry-After');
  if (raw) {
    const sec = Number(raw);
    if (Number.isFinite(sec) && sec >= 0) return Math.min(sec * 1000, 60_000);
  }
  return Math.min(1000 * 2 ** attempt, 8000);
}

export async function sleep(ms, signal) {
  if (signal?.aborted) throw signal.reason ?? new Error('MCP request aborted');
  await new Promise((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(signal?.reason ?? new Error('MCP request aborted'));
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, Math.max(0, Number(ms) || 0));
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}
