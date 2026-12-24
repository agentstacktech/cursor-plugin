/**
 * HTTP agentstack.execute via POST /mcp tools/call — uses ~/.cursor/mcp.json Bearer.
 * Bridge when Cursor plugin MCP (plugin-agentstack-*) is unsigned but Device Code wrote user-agentstack.
 */

import {
  MCP_EXECUTE_TOOL_ALIAS,
  MCP_READ_TOOL_CANONICAL,
  toolsCallErrorDetail,
} from './mcpSurfaceProbe.mjs';
import { retryDelayMs, sleep } from './mcpTransportPolicy.mjs';

const MAX_ATTEMPTS = 4;

function isReadTool(toolName) {
  return toolName === MCP_READ_TOOL_CANONICAL;
}

/** Admission / rate limit — safe to retry writes before work is committed. */
function isTransportShedStatus(status) {
  return status === 503 || status === 429;
}

/** Gateway blips — reads may retry; writes treat as outcome-unknown (no replay). */
function isAmbiguousGatewayStatus(status) {
  return status === 502 || status === 504;
}

function isRetryableReadStatus(status) {
  return isAmbiguousGatewayStatus(status) || isTransportShedStatus(status);
}

function outcomeUnknownError(message = 'tools/call outcome unknown') {
  const err = new Error(message);
  err.code = 'mcp_execute_outcome_unknown';
  err.outcome_unknown = true;
  return err;
}

function requestTimeoutError() {
  const err = new Error('mcp request timeout');
  err.code = 'mcp_request_timeout';
  return err;
}

async function sleepWithinDeadline(ms, deadlineAt) {
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) return 'deadline';
  await sleep(Math.min(Math.max(0, ms), remaining));
  return Date.now() >= deadlineAt ? 'deadline' : 'completed';
}

/**
 * @param {string} baseUrl
 * @param {Record<string, string>} authHeaders
 * @param {object} payload agentstack.execute body (steps, context, options)
 * @param {{ timeoutMs?: number }} opts
 * @returns {Promise<object>} parsed execute result (structuredContent or JSON text)
 */
async function postAgentstackToolsCall(baseUrl, authHeaders, toolName, payload, opts = {}) {
  const root = String(baseUrl || 'https://agentstack.tech').replace(/\/$/, '');
  const readTool = isReadTool(toolName);
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 130_000;
  const deadlineAt = Date.now() + timeoutMs;
  let requestDispatched = false;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      if (!readTool && requestDispatched) throw outcomeUnknownError();
      throw requestTimeoutError();
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remainingMs);
    let res;
    try {
      requestDispatched = true;
      res = await fetch(`${root}/mcp`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { name: toolName, arguments: payload },
          id: 2,
        }),
        signal: controller.signal,
      });
    } catch (fetchErr) {
      clearTimeout(timer);
      if (controller.signal.aborted) {
        if (!readTool) throw outcomeUnknownError(fetchErr?.message || 'aborted');
        if (Date.now() >= deadlineAt) throw requestTimeoutError();
        if (attempt >= MAX_ATTEMPTS - 1) throw fetchErr;
        const sleepResult = await sleepWithinDeadline(retryDelayMs(null, attempt), deadlineAt);
        if (sleepResult === 'deadline') throw requestTimeoutError();
        continue;
      }
      throw fetchErr;
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      const status = res.status;
      if (!readTool && isAmbiguousGatewayStatus(status)) {
        throw outcomeUnknownError(`tools/call HTTP ${status}`);
      }
      const canRetry = readTool
        ? isRetryableReadStatus(status) && attempt < MAX_ATTEMPTS - 1
        : isTransportShedStatus(status) && attempt < MAX_ATTEMPTS - 1;
      if (!canRetry) {
        throw new Error(`tools/call HTTP ${status}`);
      }
      const sleepResult = await sleepWithinDeadline(retryDelayMs(res, attempt), deadlineAt);
      if (sleepResult === 'deadline') throw requestTimeoutError();
      continue;
    }

    const body = await res.json();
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

  throw requestTimeoutError();
}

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
