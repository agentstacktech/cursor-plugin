/**
 * Shared MCP HTTP retry policy (SDK parity — remediation Wave 3).
 * JSON-RPC shed on POST /mcp returns HTTP 200 + error (rv-18); must retry like 503.
 */

const RETRYABLE = new Set([429, 502, 503, 504]);

/** Mirrors ``shared/middleware/http_exception_response._MCP_SHED_CODES``. */
export const MCP_TRANSPORT_SHED_TOKENS = [
  'server_busy',
  'dna_overloaded',
  'database_pool_saturated',
  'pool_saturated',
  'registry_warming',
  'admission_shed',
  'session_resolve_busy',
];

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

/** Admission / pool shed wrapped as JSON-RPC error (HTTP 200). */
export function isRetryableMcpJsonRpcShed(body) {
  if (!body || typeof body !== 'object' || !body.error) return false;
  const data = body.error.data;
  if (data && typeof data === 'object' && data.retryable === true) return true;
  const blob = JSON.stringify(body).toLowerCase();
  return MCP_TRANSPORT_SHED_TOKENS.some((token) => blob.includes(token));
}

export function jsonRpcShedRetryDelayMs(body, res, attempt) {
  const data = body?.error?.data;
  const fromPayload = Number(data?.retry_after_ms);
  if (Number.isFinite(fromPayload) && fromPayload > 0) {
    return Math.min(fromPayload, 60_000);
  }
  return retryDelayMs(res, attempt);
}
