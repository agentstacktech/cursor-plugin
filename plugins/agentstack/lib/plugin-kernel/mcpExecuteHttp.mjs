/**
 * HTTP agentstack.execute via POST /mcp tools/call — uses ~/.cursor/mcp.json Bearer.
 * Bridge when Cursor plugin MCP (plugin-agentstack-*) is unsigned but Device Code wrote user-agentstack.
 */

import {
  MCP_EXECUTE_TOOL_ALIAS,
  MCP_READ_TOOL_CANONICAL,
  toolsCallErrorDetail,
} from './mcpSurfaceProbe.mjs';
import {
  isRetryableMcpHttpStatus,
  retryDelayMs,
  sleep,
} from './mcpTransportPolicy.mjs';

function transportError(code, message, { status, outcomeUnknown = false } = {}) {
  const error = new Error(message);
  error.code = code;
  if (status !== undefined) error.status = status;
  if (outcomeUnknown) error.outcome_unknown = true;
  return error;
}

function executeOutcomeUnknown(status, cause) {
  const suffix = status ? ` after HTTP ${status}` : '';
  const detail = cause ? `: ${cause instanceof Error ? cause.message : String(cause)}` : '';
  return transportError(
    'mcp_execute_outcome_unknown',
    `MCP execute outcome unknown${suffix}${detail}; check discovery.job_status before retrying`,
    { status, outcomeUnknown: true },
  );
}

/**
 * @param {string} baseUrl
 * @param {Record<string, string>} authHeaders
 * @param {'agentstack.execute'|'agentstack.read'} toolName
 * @param {object} payload MCP execute/read body (steps, context, options)
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [opts]
 * @returns {Promise<object>} parsed result (structuredContent or JSON text)
 */
async function postAgentstackToolsCall(baseUrl, authHeaders, toolName, payload, opts = {}) {
  const root = String(baseUrl || 'https://agentstack.tech').replace(/\/$/, '');
  const maxAttempts = 4;
  const requestedTimeout = Number(opts?.timeoutMs);
  const timeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
    ? Math.min(Math.ceil(requestedTimeout), 2_147_483_647)
    : 0;
  const parentSignal = opts?.signal;
  const controller = typeof AbortController !== 'undefined' && (timeoutMs > 0 || parentSignal)
    ? new AbortController()
    : null;
  const signal = controller?.signal ?? parentSignal;
  const abortFromCaller = () => controller?.abort(parentSignal?.reason);
  if (parentSignal?.aborted) abortFromCaller();
  else parentSignal?.addEventListener('abort', abortFromCaller, { once: true });
  let timedOut = false;
  const timeout = timeoutMs > 0
    ? setTimeout(() => {
        timedOut = true;
        controller?.abort(new Error('MCP request timeout'));
      }, timeoutMs)
    : null;
  const readOnly = toolName === MCP_READ_TOOL_CANONICAL;
  let requestCouldHaveCommitted = false;
  let lastStatus;

  try {
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (signal?.aborted) throw signal.reason ?? new Error('MCP request aborted');
      requestCouldHaveCommitted = !readOnly;
      const res = await fetch(`${root}/mcp`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { name: toolName, arguments: payload },
          id: 2,
        }),
        ...(signal ? { signal } : {}),
      });
      lastStatus = res.status;
      requestCouldHaveCommitted = !readOnly
        && res.status !== 429
        && res.status !== 503
        && (res.ok || res.status === 408 || res.status >= 500);

      if (!res.ok) {
        if (
          isRetryableMcpHttpStatus(res.status, { readOnly })
          && attempt < maxAttempts - 1
        ) {
          await sleep(retryDelayMs(res, attempt), signal);
          continue;
        }
        if (requestCouldHaveCommitted) throw executeOutcomeUnknown(res.status);
        throw transportError('mcp_http_error', `tools/call HTTP ${res.status}`, { status: res.status });
      }

      let body;
      try {
        body = await res.json();
      } catch (error) {
        if (!readOnly) throw executeOutcomeUnknown(res.status, error);
        throw error;
      }
      requestCouldHaveCommitted = false;
      if (body?.error) {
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
  } catch (error) {
    if (signal?.aborted) {
      if (requestCouldHaveCommitted) throw executeOutcomeUnknown(lastStatus, error);
      throw transportError(
        timedOut ? 'mcp_request_timeout' : 'mcp_request_aborted',
        timedOut ? 'MCP request timed out' : 'MCP request aborted',
        { status: lastStatus },
      );
    }
    if (requestCouldHaveCommitted) throw executeOutcomeUnknown(lastStatus, error);
    throw error;
  } finally {
    if (timeout) clearTimeout(timeout);
    parentSignal?.removeEventListener('abort', abortFromCaller);
  }
}

/** @param {object} [opts] @param {number} [opts.timeoutMs] @param {AbortSignal} [opts.signal] */
export async function postAgentstackExecute(baseUrl, authHeaders, payload, opts = {}) {
  return postAgentstackToolsCall(baseUrl, authHeaders, MCP_EXECUTE_TOOL_ALIAS, payload, opts);
}

/** Read/evaluate channel — same wire shape as execute; server rejects writes. */
export async function postAgentstackRead(baseUrl, authHeaders, payload, opts = {}) {
  return postAgentstackToolsCall(baseUrl, authHeaders, MCP_READ_TOOL_CANONICAL, payload, opts);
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
