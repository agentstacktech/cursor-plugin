import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { agentstackAuthHeaders, describeAgentstackAuthGate } from '../../plugins/agentstack/lib/plugin-kernel/mcpConfig.mjs';
import {
  postAgentstackExecute,
  postAgentstackRead,
  resolveMcpBaseUrl,
} from '../../plugins/agentstack/lib/plugin-kernel/mcpExecuteHttp.mjs';
import { ensureDirectExecutionIntent } from '../../plugins/agentstack/lib/plugin-kernel/batchSemanticAnchor.mjs';
import { batchTimeoutMs } from './mcpOpTimeout.mjs';
import { guardDiscoveryDescribeSteps } from './mcpStepDescribeGuard.mjs';

const MCP_PATH = join(homedir(), '.cursor', 'mcp.json');

/** Single-flight session per process (W-A5). */
let _cachedSession = null;
let _cachedSessionKey = '';

export function invalidateOperatorSession() {
  _cachedSession = null;
  _cachedSessionKey = '';
}

export async function loadOperatorSession() {
  let cfg;
  try {
    cfg = JSON.parse(await readFile(MCP_PATH, 'utf8'));
  } catch {
    throw new Error('No ~/.cursor/mcp.json — /agentstack-authorize or plugin Connect');
  }
  const gate = describeAgentstackAuthGate(cfg);
  const headers = agentstackAuthHeaders(cfg);
  if (gate.kind !== 'ok' || !headers) {
    throw new Error('MCP auth not ready — auth.get_profile or mcp-auth-start --device-code');
  }
  const authKey = headers.Authorization || headers['X-API-Key'] || '';
  const baseUrl = resolveMcpBaseUrl(cfg);
  const cacheKey = `${baseUrl}\0${authKey}`;
  if (_cachedSession && _cachedSessionKey === cacheKey) {
    return _cachedSession;
  }
  _cachedSession = { cfg, headers, baseUrl };
  _cachedSessionKey = cacheKey;
  return _cachedSession;
}

/** @param {{ timeoutMs?: number }} [opts] */
export async function executeBatch(batch, opts = {}) {
  const { headers, baseUrl } = await loadOperatorSession();
  guardDiscoveryDescribeSteps(batch);
  const anchored = ensureDirectExecutionIntent(batch);
  const timeoutMs = opts.timeoutMs ?? batchTimeoutMs(anchored);

  const runOnce = async (b) => {
    const body = ensureDirectExecutionIntent(b);
    const t = opts.timeoutMs ?? batchTimeoutMs(body);
    return postAgentstackExecute(baseUrl, headers, body, {
      ...opts,
      timeoutMs: t,
    });
  };

  let result = await runOnce(anchored);
  if (
    Array.isArray(anchored?.steps) &&
    anchored.steps.length === 1 &&
    !opts._skipOperatorSliceRetry
  ) {
    const { normalizeSingleExecuteEnvelope } = await import('./mcpNormalizeWire.mjs');
    const { maybeRetryEcosystemSliceBusy } = await import('./mcpExecuteStepRetry.mjs');
    let normalized = normalizeSingleExecuteEnvelope(result);
    normalized = await maybeRetryEcosystemSliceBusy(
      normalized,
      anchored,
      async (b, o) => normalizeSingleExecuteEnvelope(await runOnce(b)),
      { timeoutMs },
    );
    const { maybeRetryIngestOrphansPlanConflict } = await import('./mcpExecuteStepRetry.mjs');
    normalized = await maybeRetryIngestOrphansPlanConflict(
      normalized,
      anchored,
      async (b, o) => normalizeSingleExecuteEnvelope(await runOnce(b)),
      { timeoutMs },
    );
    result = normalized;
  }
  const steps = anchored?.steps;
  if (result && typeof result === 'object' && Array.isArray(steps) && steps.length === 1) {
    const step = steps[0];
    if (step?.id) result._operator_step_id = step.id;
    if (step?.action) result._operator_step_action = step.action;
  }
  return result;
}

/** Read/evaluate channel — agentstack.read (fail-closed writes). */
export async function executeReadBatch(batch, opts = {}) {
  const { headers, baseUrl } = await loadOperatorSession();
  const timeoutMs = opts.timeoutMs ?? batchTimeoutMs(batch);
  return postAgentstackRead(baseUrl, headers, batch, { ...opts, timeoutMs });
}
