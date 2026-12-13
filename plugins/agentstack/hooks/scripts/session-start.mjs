#!/usr/bin/env node
// hooks/scripts/session-start.mjs
// sessionStart: lean mcp.json, refresh Bearer near expiry, keep capability snapshot fresh.
// Stdout must be a single JSON object (Cursor additional_context). Logs go to stderr.

import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  refreshTenantCapabilitySnapshotIfStale,
  tenantCapabilitySnapshotFresh,
} from '../../lib/plugin-kernel/mcpActionsCatalog.mjs';
import {
  applyAgentstackMcpBearer,
  applyAgentstackMirrorBearer,
  agentstackAuthHeaders,
  isCursorMirrorBearer,
  isDeviceCodeMcpBearer,
  normalizeAgentstackMcpConfig,
  decodeJwtPayload,
  describeAgentstackAuthGate,
  describeAgentstackMcpAuth,
  shouldAutoDeviceLogin,
  readPinnedTenantProjectId,
  formatAgentstackStatusCard,
  profileBriefFromJwt,
  switchProjectViaRest,
  AUTHORIZE_SLASH,
} from '../../lib/plugin-kernel/mcpConfig.mjs';
import {
  pluginCacheBearerDrifted,
  syncPluginRuntimeMcpBearerFromUser,
} from '../../lib/plugin-kernel/pluginMcpRuntimeSync.mjs';
import { maybeRepairAuthSliceDriftFromHook } from '../../lib/plugin-kernel/authSliceSync.mjs';
import { withMcpJsonRmW } from '../../lib/plugin-kernel/mcpJsonRmW.mjs';
import {
  loadConfidentialClient,
  spawnDetachedDeviceCode,
  isDeviceLoginLockBusy,
} from '../../lib/plugin-kernel/deviceCodeClient.mjs';

const BASE_URL = process.env.AGENTSTACK_BASE_URL || 'https://agentstack.tech';
const CLIENT_ID = 'cursor-plugin';
const CURSOR_DIR = join(homedir(), '.cursor');
const MCP_PATH = join(CURSOR_DIR, 'mcp.json');
const REFRESH_PATH = join(CURSOR_DIR, 'agentstack-refresh');
const REFRESH_BUFFER_SECONDS = 120;
const OAUTH_REFRESH_BUFFER_SECONDS = 45 * 60;
const SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const FROM_HOOK = process.argv.includes('--from-hook');
const AUTO_LOGIN_OFF = process.env.AGENTSTACK_DISABLE_AUTO_LOGIN === '1';

function log(msg) {
  process.stderr.write(`[agentstack] ${msg}\n`);
}

function emitSessionStart(parts) {
  const additional_context = parts.filter(Boolean).join('\n');
  const body = additional_context ? { additional_context } : {};
  process.stdout.write(`${JSON.stringify(body)}\n`);
}

async function readMcp() {
  try {
    return JSON.parse(await readFile(MCP_PATH, 'utf8'));
  } catch {
    return null;
  }
}

async function writeMcpFile(cfg) {
  await withMcpJsonRmW(CURSOR_DIR, () => cfg);
}

async function writeMcp(cfg, accessToken) {
  const pinned = await readPinnedTenantProjectId(CURSOR_DIR);
  const token = String(accessToken || '').trim();
  if (isDeviceCodeMcpBearer(token)) {
    applyAgentstackMcpBearer(cfg, { accessToken: token, baseUrl: BASE_URL, projectId: pinned });
  } else if (isCursorMirrorBearer(token)) {
    applyAgentstackMirrorBearer(cfg, { accessToken: token, baseUrl: BASE_URL, projectId: pinned });
  } else {
    throw new Error('writeMcp: unsupported access token shape');
  }
  await writeMcpFile(cfg);
  await syncPluginRuntimeMcpBearerFromUser({ baseUrl: BASE_URL }).catch(() => null);
}

function parseRefreshFile(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    const data = JSON.parse(trimmed);
    return data.refresh_token || null;
  }
  return trimmed;
}

async function writeRefreshFile(data) {
  if (!data.refresh_token) return;
  await writeFile(REFRESH_PATH, JSON.stringify({
    refresh_token: data.refresh_token,
    scope: data.scope || null,
    token_type: data.token_type || 'Bearer',
    obtained_at: new Date().toISOString(),
  }, null, 2), 'utf8');
  try {
    await chmod(REFRESH_PATH, 0o600);
  } catch {
    /* Windows */
  }
}

async function refresh(refreshToken, traceId) {
  const { clientId, clientSecret } = await loadConfidentialClient({
    builtinClientId: CLIENT_ID,
  });
  const params = {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId,
  };
  if (clientSecret) params.client_secret = clientSecret;
  const res = await fetch(`${BASE_URL}/api/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Trace-Id': traceId },
    body: new URLSearchParams(params),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`refresh failed: HTTP ${res.status} — ${body} (trace ${traceId})`);
  }
  return res.json();
}

async function maybeRefreshCapabilitySnapshot(authHeaders) {
  try {
    const result = await refreshTenantCapabilitySnapshotIfStale(
      CURSOR_DIR,
      BASE_URL,
      authHeaders,
      { maxAgeMs: SNAPSHOT_MAX_AGE_MS },
    );
    if (result.reason === 'fresh') {
      log(`capability snapshot fresh (${result.actionCount} actions)`);
    } else if (result.reason === 'not_modified') {
      log(`capability snapshot unchanged (304, ${result.actionCount} actions)`);
    } else if (result.refreshed) {
      log(`capability snapshot ${result.reason} (${result.actionCount} actions)`);
    }
  } catch {
    /* best effort */
  }
}

async function maybeRotateBearer(cfg) {
  const bearer = cfg?.mcpServers?.agentstack?.headers?.Authorization;
  if (!bearer || !bearer.startsWith('Bearer ')) return null;

  const token = bearer.slice('Bearer '.length).trim();
  const payload = decodeJwtPayload(token);
  if (!payload) return null;

  const jwtType = payload.type || null;
  // Device Code PAT (user_api_key): long-lived integration key — no OAuth refresh pair.
  if (jwtType === 'user_api_key') return null;

  if (jwtType === 'user_token') {
    log(`Session user_token in mcp.json — run ${AUTHORIZE_SLASH} (Device Code PAT).`);
    return (
      `AgentStack mcp.json has browser session JWT (user_token), not integration PAT. Run ${AUTHORIZE_SLASH}.`
    );
  }

  if (typeof payload.exp !== 'number') return null;

  const secondsLeft = payload.exp - Math.floor(Date.now() / 1000);
  const refreshBuffer =
    jwtType === 'oauth_access_token' ? OAUTH_REFRESH_BUFFER_SECONDS : REFRESH_BUFFER_SECONDS;
  if (secondsLeft > refreshBuffer) return null;

  let refreshToken = null;
  try {
    refreshToken = parseRefreshFile(await readFile(REFRESH_PATH, 'utf8'));
  } catch {
    /* none */
  }

  if (!refreshToken) {
    log(`Bearer is near expiry and no refresh token is stored. Run ${AUTHORIZE_SLASH}.`);
    if (jwtType === 'oauth_access_token') {
      return (
        'reconnect_soon=true — OAuth access token near expiry and no ~/.cursor/agentstack-refresh. ' +
        'Click Connect on plugin AgentStack MCP (G-A174) or run /agentstack-authorize.'
      );
    }
    return `AgentStack Bearer is near expiry with no refresh token. Run ${AUTHORIZE_SLASH}.`;
  }

  try {
    const traceId = randomUUID();
    const data = await refresh(refreshToken, traceId);
    await writeMcp(cfg, data.access_token);
    await writeRefreshFile(data.refresh_token ? data : { ...data, refresh_token: refreshToken });
    await syncPluginRuntimeMcpBearerFromUser({ baseUrl: BASE_URL }).catch(() => null);
    log(`Bearer refreshed, expires in ${data.expires_in || '?'}s. trace=${traceId}`);
    return null;
  } catch (e) {
    log(`Refresh failed: ${e.message}. Run ${AUTHORIZE_SLASH}.`);
    return `AgentStack Bearer refresh failed. Run ${AUTHORIZE_SLASH}. (${e.message})`;
  }
}

async function maybeAutoDeviceLogin(gateKind) {
  if (!shouldAutoDeviceLogin(gateKind, { fromHook: FROM_HOOK, disable: AUTO_LOGIN_OFF })) {
    return null;
  }
  if (await isDeviceLoginLockBusy(CURSOR_DIR)) {
    log('auto Device Code skipped (lock busy)');
    return (
      'AgentStack Device Code is already waiting for Activate approval. ' +
      'Finish that tab, then Developer: Reload Window. Plugin MCP: click Connect; Device Code also writes user-agentstack.'
    );
  }
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const pluginRoot = join(scriptsDir, '..', '..');
  const pid = spawnDetachedDeviceCode(join(scriptsDir, 'device-code.mjs'), ['--scope-preset=full'], {
    cwd: pluginRoot,
  });
  log(`auto Device Code spawned pid=${pid}`);
  return (
    'Opened AgentStack Activate in the browser (auto Device Code). Approve it, then ' +
    'Developer: Reload Window. Plugin MCP should appear — click Connect (G-A174), or use user-agentstack from ~/.cursor/mcp.json. ' +
    `If no tab opened, run ${AUTHORIZE_SLASH}. Free 1/1 keys: revoke an extra PAT at ` +
    'https://agentstack.tech/user/profile?tab=api first. Set AGENTSTACK_DISABLE_AUTO_LOGIN=1 to skip auto-login.'
  );
}

async function main() {
  const pin = await readPinnedTenantProjectId(CURSOR_DIR);
  let cfg = await readMcp();
  if (cfg) {
    const { cfg: normalized, changed } = normalizeAgentstackMcpConfig(cfg, {
      baseUrl: BASE_URL,
      projectId: pin,
    });
    cfg = normalized;
    if (changed) {
      await writeMcpFile(cfg);
      log('mcp.json agentstack entry normalized (lean streamable-http)');
      await syncPluginRuntimeMcpBearerFromUser({ baseUrl: BASE_URL }).catch(() => null);
    }
  }

  const gate = describeAgentstackAuthGate(cfg);
  const extras = [];

  if (FROM_HOOK) {
    try {
      const { repaired, synced } = await maybeRepairAuthSliceDriftFromHook();
      if (repaired) {
        log(`auth-slice repaired (${synced.length} files) — Reload Window if plugin MCP shows 0 tools`);
        extras.push(
          'AgentStack: synced auth hooks/kernel into Cursor plugin cache. ' +
            'Developer: Reload Window if plugin-agentstack-* shows 0 tools; then Connect at ' +
            'https://agentstack.tech/mcp/connect',
        );
      }
    } catch (e) {
      log(`auth-slice repair skipped: ${e.message}`);
    }
  }
  let authHeaders = agentstackAuthHeaders(cfg);

  const autoMsg = await maybeAutoDeviceLogin(gate.kind);
  if (autoMsg) extras.push(autoMsg);
  else if (gate.kind === 'ok' && authHeaders) {
    const rotateMsg = await maybeRotateBearer(cfg);
    if (rotateMsg) extras.push(rotateMsg);
    cfg = await readMcp();
    authHeaders = agentstackAuthHeaders(cfg);
  } else if (gate.kind === 'unsigned' && FROM_HOOK) {
    extras.push(
      'AgentStack hooks: no Bearer in ~/.cursor/mcp.json. If plugin MCP Connect is signed in, ' +
      'that is normal — use agentstack.execute on the plugin server. For hooks/catalog snapshot ' +
      `via user-agentstack, run ${AUTHORIZE_SLASH} once.`,
    );
  }

  const gateFinal = describeAgentstackAuthGate(cfg);
  if (
    gateFinal.kind === 'null_caps' ||
    gateFinal.kind === 'placeholder' ||
    gateFinal.kind === 'expired_pat'
  ) {
    try {
      const { resetPluginCacheMcpToOAuthOnly } = await import(
        '../../lib/plugin-kernel/pluginMcpRuntimeSync.mjs'
      );
      const cleared = await resetPluginCacheMcpToOAuthOnly({ baseUrl: BASE_URL });
      if (cleared.length) {
        log(`cleared invalid Bearer from plugin cache (${cleared.length})`);
        extras.push(
          'AgentStack: plugin cache reset to OAuth-only (invalid session JWT in mcp.json). ' +
            `Run ${AUTHORIZE_SLASH} or Connect (G-A174), then Reload Window.`,
        );
      }
    } catch {
      /* best effort */
    }
  }
  // Plugin server stays OAuth URL-only. A copied Bearer fights Connect and drops tools.
  try {
    const drifted = await pluginCacheBearerDrifted(cfg, { baseUrl: BASE_URL });
    const sync = drifted
      ? await syncPluginRuntimeMcpBearerFromUser({ baseUrl: BASE_URL })
      : { updated: [] };
    if (sync.updated?.length) {
      log(`plugin mcp.json reset to OAuth URL-only (${sync.updated.length})`);
      extras.push(
        'AgentStack DUAL_SURFACE: plugin-agentstack-* is OAuth-only (Connect after Reload). ' +
          'Your Device Code PAT in ~/.cursor/mcp.json is still valid — hooks and mcp-execute.mjs unchanged.',
      );
    }
  } catch {
    /* best effort */
  }

  if (authHeaders && gateFinal.kind === 'ok') {
    const snapFresh = await tenantCapabilitySnapshotFresh(CURSOR_DIR, {
      maxAgeMs: SNAPSHOT_MAX_AGE_MS,
    });
    if (!snapFresh) {
      await maybeRefreshCapabilitySnapshot(authHeaders);
    } else {
      log('capability snapshot fresh — skip catalog fetch');
    }
    if (pin && cfg) {
      authHeaders = agentstackAuthHeaders(cfg);
      const bearer = authHeaders?.Authorization?.startsWith('Bearer ')
        ? authHeaders.Authorization.slice('Bearer '.length).trim()
        : '';
      const payload = bearer ? decodeJwtPayload(bearer) : null;
      const jwtPid =
        payload?.project_id != null ? Number(payload.project_id) : null;
      if (jwtPid != null && Number(pin) !== jwtPid) {
        log(`pin ${pin} differs from credential project ${jwtPid} — not rewriting the token`);
        extras.push(
          `AgentStack credential is project ${jwtPid}. Pin file says ${pin}. ` +
            'The token is left on its own project. Pass context.project_id when a call must use another workspace.',
        );
      }
    }
  }

  authHeaders = agentstackAuthHeaders(cfg);
  const profile =
    authHeaders && gateFinal.kind === 'ok' ? profileBriefFromJwt(authHeaders) : null;
  extras.unshift(
    formatAgentstackStatusCard({
      gateKind: gateFinal.kind,
      additionalContext: gateFinal.additionalContext,
      auth: describeAgentstackMcpAuth(cfg),
      pin,
      profile,
      transportRecommended:
        gateFinal.authMode === 'api_key'
          ? 'api_key'
          : gateFinal.authMode === 'bearer_pat'
            ? 'device_code'
            : undefined,
    }),
  );

  if (!pin) {
    extras.push(
      'AgentStack tenant scope unset: set context.project_id (MCP batch options) after projects.get_projects. ' +
        'Prompt: GET /mcp/prompts/get?name=agentstack_session_setup · Command: /agentstack-product-flow',
    );
  }

  emitSessionStart(extras);
}

main().catch((e) => {
  log(`session-start hook error: ${e.message}`);
  emitSessionStart([
    `AgentStack session-start hook failed. Run ${AUTHORIZE_SLASH} or /agentstack-diagnose.`,
  ]);
});
