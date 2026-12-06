/**
 * HTTP agentstack.execute via POST /mcp tools/call — uses ~/.cursor/mcp.json Bearer.
 * Bridge when Cursor plugin MCP (plugin-agentstack-*) is unsigned but Device Code wrote user-agentstack.
 */

import { MCP_EXECUTE_TOOL_ALIAS, toolsCallErrorDetail } from './mcpSurfaceProbe.mjs';
import {
  abortSignalTimeout,
  mergeAbortSignals,
  readJsonBody,
} from './mcpFetchSignals.mjs';
import {
  isRetryableMcpHttpStatus,
  isRetryableMcpJsonRpcShed,
  jsonRpcShedRetryDelayMs,
  retryDelayMs,
  sleep,
} from './mcpTransportPolicy.mjs';
import { MCP_SYNC_BATCH_CLIENT_TIMEOUT_MS } from '../../../../scripts/lib/mcpTransportBudgets.mjs';

export const MCP_READ_TOOL_ALIAS = 'agentstack_read';

/**
 * @param {string} baseUrl
 * @param {Record<string, string>} authHeaders
 * @param {string} toolName
 * @param {object} payload
 * @param {{ timeoutMs?: number, maxAttempts?: number, signal?: AbortSignal }} [opts]
 * @returns {Promise<object>}
 */
export async function postAgentstackToolsCall(
  baseUrl,
  authHeaders,
  toolName,
  payload,
  opts = {},
) {
  const root = String(baseUrl || 'https://agentstack.tech').replace(/\/$/, '');
  const envAttempts = Number(process.env.AGENTSTACK_MCP_HTTP_MAX_ATTEMPTS || '');
  const maxAttempts = Math.max(
    1,
    Math.min(
      4,
      Number.isFinite(envAttempts) && envAttempts > 0
        ? envAttempts
        : Number(opts.maxAttempts ?? 4),
    ),
  );
  const envTimeout = Number(
    process.env.AGENTSTACK_MCP_FETCH_TIMEOUT_MS || MCP_SYNC_BATCH_CLIENT_TIMEOUT_MS,
  );
  const timeoutMs = Math.max(15_000, Number(opts.timeoutMs ?? envTimeout));
  const connectBudgetMs = Math.min(
    timeoutMs,
    Math.max(8_000, Number(process.env.AGENTSTACK_MCP_CONNECT_TIMEOUT_MS || 25_000)),
  );
  let res;
  let body;
  let prevWasJsonShed = false;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const attemptTimeoutMs =
      attempt > 0 &&
      res != null &&
      (isRetryableMcpHttpStatus(res.status) || prevWasJsonShed)
        ? connectBudgetMs
        : timeoutMs;
    const signal = mergeAbortSignals(attemptTimeoutMs, opts.signal);
    res = await fetch(`${root}/mcp`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: toolName, arguments: payload },
        id: 2,
      }),
      signal,
    });
    const bodyReadMs = Math.min(
      timeoutMs,
      Math.max(5_000, Number(process.env.AGENTSTACK_MCP_BODY_READ_TIMEOUT_MS || 30_000)),
    );
    body = await readJsonBody(res, abortSignalTimeout(bodyReadMs));
    const httpRetry =
      !res.ok && isRetryableMcpHttpStatus(res.status) && attempt < maxAttempts - 1;
    const jsonRpcRetry =
      res.ok && isRetryableMcpJsonRpcShed(body) && attempt < maxAttempts - 1;
    if (httpRetry) {
      await sleep(retryDelayMs(res, attempt));
      continue;
    }
    if (jsonRpcRetry) {
      await sleep(jsonRpcShedRetryDelayMs(body, res, attempt));
      prevWasJsonShed = true;
      continue;
    }
    prevWasJsonShed = false;
    break;
  }
  if (!res.ok) {
    const trace = res.headers?.get?.('x-trace-id') || res.headers?.get?.('X-Trace-Id');
    const traceHint = trace ? ` trace=${trace}` : '';
    const warmingHint =
      res.status === 503
        ? ' (upstream_unavailable — wait ~15s after deploy; retry system.ping or discovery.list)'
        : res.status === 500
          ? ' (transient — retry or AGENTSTACK_MCP_RETRY_500=1)'
          : '';
    throw new Error(`tools/call HTTP ${res.status}${warmingHint}${traceHint}`);
  }
  if (body?.error) {
    if (isRetryableMcpJsonRpcShed(body)) {
      const err = new Error(body.error.message || 'mcp_server_busy');
      err.code = 'mcp_server_busy';
      throw err;
    }
    throw new Error(body.error.message || 'MCP JSON-RPC error');
  }
  if (body?.result?.isError !== false) {
    throw new Error(toolsCallErrorDetail(body));
  }
  const structured = body?.result?.structuredContent;
  if (structured && typeof structured === 'object') {
    return structured;
  }
  const text = body?.result?.content?.[0]?.text;
  if (typeof text === 'string' && text.trim()) {
    try {
      return JSON.parse(text);
    } catch {
      return { raw: text };
    }
  }
  return body?.result ?? {};
}

export async function postAgentstackExecute(baseUrl, headers, payload, opts = {}) {
  return postAgentstackToolsCall(
    baseUrl,
    headers,
    MCP_EXECUTE_TOOL_ALIAS,
    payload,
    opts,
  );
}

export async function postAgentstackRead(baseUrl, headers, payload, opts = {}) {
  return postAgentstackToolsCall(baseUrl, headers, MCP_READ_TOOL_ALIAS, payload, opts);
}

/**
 * @param {object|null} cfg mcp.json
 * @param {string} [baseUrl]
 * @returns {string}
 */
export function resolveMcpBaseUrl(cfg, baseUrl) {
  const fromEnv = process.env.AGENTSTACK_BASE_URL;
  if (fromEnv) return String(fromEnv).replace(/\/$/, '');
  if (baseUrl) return String(baseUrl).replace(/\/$/, '');
  const url = cfg?.mcpServers?.agentstack?.url;
  if (typeof url === 'string' && url.includes('/mcp')) {
    return url.replace(/\/mcp\/?$/, '');
  }
  return 'https://agentstack.tech';
}