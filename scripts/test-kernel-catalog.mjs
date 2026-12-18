#!/usr/bin/env node
/**
 * Unit checks for plugin-kernel catalog flatten + OAuth pending body handling.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  flattenMcpActionsCatalog,
  actionsFromSnapshot,
  tenantActionsFromCatalog,
  buildTenantCapabilitySnapshot,
} from '../plugins/agentstack/lib/plugin-kernel/mcpActionsCatalog.mjs';
import {
  evaluateMcpToolSurface as evaluateRuntimeMcpToolSurface,
} from '../plugins/agentstack/lib/plugin-kernel/mcpSurfaceProbe.mjs';
import { filterTenantActions, inferDocAudience } from '../plugins/agentstack/lib/plugin-kernel/docAudienceFilter.mjs';
import {
  applyAgentstackMcpBearer,
  normalizeAgentstackMcpConfig,
  agentstackAuthHeaders,
  stripLeanServerKeys,
  decodeJwtPayload,
  describeAgentstackMcpAuth,
  describeAgentstackAuthGate,
  pluginMcpOAuthError,
  pluginMcpPointerError,
  AUTHORIZE_SLASH,
  isTenantProjectId,
  gateNeedsDeviceLogin,
  shouldAutoDeviceLogin,
  readPinnedTenantProjectId,
  PROJECT_PIN_FILENAME,
  formatAgentstackStatusCard,
  describeMcpWriteCapGap,
} from '../plugins/agentstack/lib/plugin-kernel/mcpConfig.mjs';
import {
  buildPluginRuntimeMcpConfig,
  oauthOnlyPluginRuntimeMcpConfig,
  pluginMcpRuntimeCacheError,
} from '../plugins/agentstack/lib/plugin-kernel/pluginMcpRuntimeSync.mjs';
import {
  evaluateMcpToolSurface,
  MCP_EXECUTE_TOOL_CANONICAL,
  minimalExecuteToolFixture,
  toolsCallErrorDetail,
  interpretPluginCacheProbe,
  pluginCacheMcpPostContext,
  probePluginCacheToolsList,
} from './lib/mcpSurfaceProbe.mjs';
import {
  extractMcpAction,
  extractMcpExecuteSteps,
} from '../plugins/agentstack/lib/plugin-kernel/extractMcpAction.mjs';
import { loadConfidentialClient, beginDeviceLoginLock, endDeviceLoginLock, isDeviceLoginLockBusy } from '../plugins/agentstack/lib/plugin-kernel/deviceCodeClient.mjs';

const catalog = {
  version: '2.0',
  total_actions: 2,
  domains: {
    auth: [{ action: 'auth.login', required_cap: 'auth.write', summary: 'Login' }],
    hosting: [{ action: 'hosting.publish', required_cap: 'hosting.write' }],
  },
};

const flat = flattenMcpActionsCatalog(catalog);
assert.equal(flat.length, 2);
assert.equal(flat[0].action, 'auth.login');
assert.equal(flat[1].required_cap, 'hosting.write');

const snap = { fetched_at: 1, actions: flat };
assert.equal(actionsFromSnapshot(snap).length, 2);

const legacy = { fetched_at: 1, actions: catalog };
assert.equal(actionsFromSnapshot(legacy).length, 2);
assert.equal(actionsFromSnapshot({ catalog }).length, 2);

const mixed = {
  domains: {
    auth: [{ action: 'auth.login', summary: 'Login' }],
    admin: [{ action: 'admin.database.schema_inventory', summary: 'Ops: schema' }],
    social: [{ action: 'social.admin.list_channels', summary: 'List channels' }],
  },
};
assert.equal(inferDocAudience('admin.foo'), 'operator');
assert.equal(inferDocAudience('social.admin.foo'), 'operator');
assert.equal(filterTenantActions(flattenMcpActionsCatalog(mixed)).length, 1);
assert.equal(tenantActionsFromCatalog(mixed).length, 1);
assert.equal(tenantActionsFromCatalog(mixed)[0].action, 'auth.login');
assert.equal(buildTenantCapabilitySnapshot(mixed, { now: 42 }).fetched_at, 42);
assert.equal(buildTenantCapabilitySnapshot(mixed, { now: 42 }).total_actions, 1);
assert.equal(buildTenantCapabilitySnapshot(mixed, { now: 42 }).audience, 'tenant');
assert.equal(
  buildTenantCapabilitySnapshot({ ...mixed, catalog_etag: 'abc123' }, { now: 42 }).catalog_etag,
  'abc123',
);
assert.equal(buildTenantCapabilitySnapshot(mixed, { now: 42, catalogEtag: 'def456' }).catalog_etag, 'def456');

const jwtHeader = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
const jwtPatPayload = Buffer.from(
  JSON.stringify({ type: 'user_api_key', user_id: 7, service_caps: ['mcp_read'], exp: 9999999999 }),
).toString('base64url');
const fixturePatJwt = `${jwtHeader}.${jwtPatPayload}.sig`;

assert.throws(
  () =>
    applyAgentstackMcpBearer(
      { mcpServers: { agentstack: { headers: {} } } },
      { accessToken: 'opaque-not-jwt', baseUrl: 'https://agentstack.tech' },
    ),
  /user_api_key PAT/,
);

const cfg = applyAgentstackMcpBearer(
  {
    mcpServers: {
      agentstack: {
        type: 'streamable-http',
        url: 'https://old.example/mcp',
        tools: { enabled: true },
        headers: { 'X-API-Key': 'ask_old', Authorization: 'Bearer stale' },
      },
    },
  },
  { accessToken: fixturePatJwt, baseUrl: 'https://agentstack.tech' },
);
assert.equal(cfg.mcpServers.agentstack.type, 'streamable-http');
assert.equal(cfg.mcpServers.agentstack.url, 'https://agentstack.tech/mcp');
assert.equal(cfg.mcpServers.agentstack.headers.Authorization, `Bearer ${fixturePatJwt}`);
assert.equal(cfg.mcpServers.agentstack.headers['X-API-Key'], undefined);
assert.equal(cfg.mcpServers.agentstack.tools, undefined);

const dirty = {
  mcpServers: {
    agentstack: {
      type: 'streamable-http',
      url: 'https://agentstack.tech/mcp',
      tools: { enabled: true, autoDiscover: true },
      headers: { 'X-API-Key': 'ask_test', 'Content-Type': 'application/json' },
    },
  },
};
const { cfg: cleaned, changed } = normalizeAgentstackMcpConfig(dirty, {
  baseUrl: 'https://agentstack.tech',
});
assert.equal(changed, true);
assert.equal(cleaned.mcpServers.agentstack.tools, undefined);
assert.equal(cleaned.mcpServers.agentstack.headers['X-API-Key'], 'ask_test');
assert.deepEqual(agentstackAuthHeaders(cleaned), {
  'X-API-Key': 'ask_test',
  'X-Project-ID': '1',
});

const devDirty = {
  mcpServers: {
    'agentstack-dev': {
      type: 'streamable-http',
      baseUrl: 'http://127.0.0.1:8000/mcp',
      url: 'http://127.0.0.1:8000/mcp',
      tools: { enabled: true, autoDiscover: true },
      headers: { 'X-API-Key': 'ask_dev' },
    },
  },
};
const { cfg: devClean, changed: devChanged } = normalizeAgentstackMcpConfig(devDirty);
assert.equal(devChanged, true);
assert.equal(devClean.mcpServers['agentstack-dev'].tools, undefined);
assert.equal(devClean.mcpServers['agentstack-dev'].baseUrl, undefined);
assert.equal(devClean.mcpServers['agentstack-dev'].url, 'http://127.0.0.1:8000/mcp');

assert.deepEqual(stripLeanServerKeys({ url: 'https://x/mcp', tools: {}, baseUrl: 'https://x/mcp' }), {
  url: 'https://x/mcp',
});

const readToolFixture = {
  name: 'agentstack.read',
  inputSchema: { type: 'object', properties: { steps: { type: 'array' } } },
  annotations: { readOnlyHint: true },
};
const discoverToolFixture = {
  name: 'agentstack.discover',
  inputSchema: { type: 'object' },
  annotations: { readOnlyHint: true },
};
assert.equal(evaluateMcpToolSurface([minimalExecuteToolFixture(), readToolFixture]).ok, true);
assert.equal(
  evaluateRuntimeMcpToolSurface([minimalExecuteToolFixture(), readToolFixture]).ok,
  true,
);
assert.equal(
  evaluateRuntimeMcpToolSurface([
    minimalExecuteToolFixture(),
    readToolFixture,
    discoverToolFixture,
  ]).ok,
  true,
);
assert.equal(evaluateMcpToolSurface([readToolFixture, minimalExecuteToolFixture()]).ok, true);
assert.equal(
  evaluateMcpToolSurface([
    minimalExecuteToolFixture(),
    readToolFixture,
    discoverToolFixture,
  ]).ok,
  true,
);
assert.match(
  evaluateMcpToolSurface([
    minimalExecuteToolFixture(),
    readToolFixture,
    { ...discoverToolFixture, annotations: { readOnlyHint: false } },
  ]).reason,
  /read-only object tool/,
);
assert.match(
  evaluateMcpToolSurface([minimalExecuteToolFixture(), readToolFixture, {}]).reason,
  /unnamed/,
);
assert.match(
  evaluateMcpToolSurface([minimalExecuteToolFixture()]).reason,
  /missing agentstack\.read/,
);
assert.match(
  evaluateMcpToolSurface([
    minimalExecuteToolFixture(),
    { ...readToolFixture, annotations: { readOnlyHint: false } },
  ]).reason,
  /annotations\.readOnlyHint=true/,
);
assert.match(
  evaluateMcpToolSurface([
    minimalExecuteToolFixture(),
    { ...readToolFixture, inputSchema: { type: 'object' } },
  ]).reason,
  /inputSchema missing object steps/,
);
assert.match(
  evaluateMcpToolSurface([
    minimalExecuteToolFixture(),
    readToolFixture,
    readToolFixture,
  ]).reason,
  /duplicate agentstack\.read/,
);
assert.match(
  evaluateMcpToolSurface([
    minimalExecuteToolFixture(),
    readToolFixture,
    { name: 'legacy.extra' },
  ]).reason,
  /unexpected legacy\.extra/,
);
const unsignedCache = pluginCacheMcpPostContext({
  mcpServers: { agentstack: { type: 'streamable-http', url: 'https://agentstack.tech/mcp' } },
});
assert.equal(unsignedCache.signed, false);
assert.equal(
  interpretPluginCacheProbe({
    signed: false,
    toolCount: 1,
    surface: evaluateMcpToolSurface([minimalExecuteToolFixture(), readToolFixture]),
  }).cursorLikelyZeroTools,
  false,
);
assert.equal(evaluateMcpToolSurface([{ name: 'a' }, { name: 'b' }]).ok, false);
const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      result: { tools: [minimalExecuteToolFixture(), readToolFixture] },
    }),
  });
  const probe = await probePluginCacheToolsList({
    mcpServers: { agentstack: { type: 'streamable-http', url: 'https://agentstack.tech/mcp' } },
  });
  assert.equal(probe.surface.ok, true);
  assert.equal(probe.cursorLikelyZeroTools, false);
} finally {
  globalThis.fetch = originalFetch;
}
assert.match(
  toolsCallErrorDetail({
    result: {
      isError: true,
      content: [{
        type: 'text',
        text: JSON.stringify({
          error: 'Unrestricted API keys (service_caps=null) are disabled in production.',
          error_code: 'service_caps_required_in_prod',
        }),
      }],
    },
  }),
  /service_caps_required_in_prod/,
);

const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
const payload = Buffer.from(
  JSON.stringify({ type: 'user_api_key', user_id: 7, service_caps: null, exp: 9999999999 }),
).toString('base64url');
const fakeJwt = `${header}.${payload}.sig`;
const validPatPayload = Buffer.from(
  JSON.stringify({ type: 'user_api_key', user_id: 7, service_caps: ['mcp_read'], exp: 9999999999 }),
).toString('base64url');
const fakePatJwt = `${header}.${validPatPayload}.sig`;
assert.equal(decodeJwtPayload(fakeJwt).type, 'user_api_key');
assert.equal(decodeJwtPayload(fakePatJwt).type, 'user_api_key');
assert.equal(isTenantProjectId(1), false);
assert.equal(isTenantProjectId(1444), true);
const described = describeAgentstackMcpAuth({
  mcpServers: {
    agentstack: {
      headers: { Authorization: `Bearer ${fakeJwt}`, 'X-Project-ID': '1' },
    },
  },
});
assert.equal(described.serviceCaps, 'null');
assert.equal(described.projectHeader, '1');
assert.equal(AUTHORIZE_SLASH, '/agentstack-authorize');
assert.equal(describeAgentstackAuthGate(null).kind, 'unsigned');
assert.match(describeAgentstackAuthGate(null).additionalContext, /agentstack-authorize/);
assert.equal(describeAgentstackAuthGate({ mcpServers: { agentstack: { headers: { Authorization: `Bearer ${fakeJwt}` } } } }).kind, 'null_caps');
const sessionPayload = Buffer.from(
  JSON.stringify({ type: 'user_token', user_id: 1, service_caps: null, exp: 9999999999 }),
).toString('base64url');
const sessionJwt = `${header}.${sessionPayload}.sig`;
const sessionGate = describeAgentstackAuthGate({
  mcpServers: { agentstack: { headers: { Authorization: `Bearer ${sessionJwt}`, 'X-Project-ID': '1444' } } },
});
assert.equal(sessionGate.kind, 'ok');
assert.equal(sessionGate.authMode, 'session_jwt');
const apiKeyWins = describeAgentstackAuthGate({
  mcpServers: {
    agentstack: {
      headers: { Authorization: `Bearer ${fakeJwt}`, 'X-API-Key': 'ask_admin_fixture', 'X-Project-ID': '1444' },
    },
  },
});
assert.equal(apiKeyWins.kind, 'ok');
assert.equal(apiKeyWins.authMode, 'api_key');
assert.equal(
  agentstackAuthHeaders({
    mcpServers: {
      agentstack: {
        headers: { Authorization: `Bearer ${fakeJwt}`, 'X-API-Key': 'ask_admin_fixture' },
      },
    },
  })['X-API-Key'],
  'ask_admin_fixture',
);
assert.equal(
  describeAgentstackAuthGate({
    mcpServers: { agentstack: { headers: { Authorization: 'Bearer ${AGENTSTACK_ACCESS_TOKEN}' } } },
  }).kind,
  'placeholder',
);
assert.equal(
  describeAgentstackAuthGate({
    mcpServers: { agentstack: { headers: { 'X-API-Key': 'ask_test' } } },
  }).kind,
  'ok',
);
assert.match(
  formatAgentstackStatusCard({
    gateKind: 'ok',
    auth: { userId: 1, serviceCaps: 'list:17', expInSec: 7200, projectHeader: '1444' },
    pin: 1444,
    profile: { displayName: 'Lance', role: 'owner' },
  }),
  /Lance/,
);
assert.match(formatAgentstackStatusCard({ gateKind: 'unsigned' }), /agentstack-authorize/);

assert.equal(
  describeMcpWriteCapGap({
    mcpServers: {
      agentstack: { headers: { Authorization: `Bearer ${fakeJwt}` } },
    },
  }).missing,
  true,
);

assert.equal(pluginMcpPointerError({ mcpServers: './mcp.json' }), null);
assert.match(pluginMcpPointerError({ mcpServers: { agentstack: {} } }), /string path/);
assert.equal(
  pluginMcpOAuthError({
    mcpServers: { agentstack: { type: 'streamable-http', url: 'https://agentstack.tech/mcp' } },
  }),
  null,
);

const runtimeCfg = buildPluginRuntimeMcpConfig({
  mcpServers: {
    agentstack: {
      headers: { Authorization: `Bearer ${fakePatJwt}`, 'X-Project-ID': '1444' },
    },
  },
});
assert.ok(runtimeCfg.mcpServers.agentstack.headers.Authorization.startsWith('Bearer '));
assert.throws(
  () =>
    buildPluginRuntimeMcpConfig({
      mcpServers: { agentstack: { headers: { Authorization: `Bearer ${fakeJwt}`, 'X-Project-ID': '1444' } } },
    }),
  /mirrorable|PAT|service_caps/,
);
assert.match(
  pluginMcpRuntimeCacheError({
    mcpServers: {
      agentstack: {
        type: 'streamable-http',
        url: 'https://agentstack.tech/mcp',
        headers: { Authorization: `Bearer ${fakeJwt}` },
      },
    },
  }),
  /service_caps|PAT/,
);
assert.equal(pluginMcpRuntimeCacheError(runtimeCfg), null);
assert.match(pluginMcpOAuthError(runtimeCfg), /Authorization/);
const oauthOnly = oauthOnlyPluginRuntimeMcpConfig({ baseUrl: 'https://agentstack.tech' });
assert.equal(oauthOnly.mcpServers.agentstack.headers.Authorization, undefined);
assert.equal(pluginMcpOAuthError(oauthOnly), null);
assert.match(
  pluginMcpOAuthError({
    mcpServers: {
      agentstack: {
        type: 'streamable-http',
        url: 'https://agentstack.tech/mcp',
        headers: { Authorization: 'Bearer ${AGENTSTACK_ACCESS_TOKEN}' },
      },
    },
  }),
  /placeholder|Authorization/,
);

const keptPin = applyAgentstackMcpBearer(
  {
    mcpServers: {
      agentstack: {
        type: 'streamable-http',
        url: 'https://agentstack.tech/mcp',
        headers: { Authorization: 'Bearer old', 'X-Project-ID': '1444' },
      },
    },
  },
  { accessToken: fixturePatJwt, baseUrl: 'https://agentstack.tech', projectId: 1 },
);
assert.equal(keptPin.mcpServers.agentstack.headers['X-Project-ID'], '1');

const droppedEco = applyAgentstackMcpBearer(
  { mcpServers: { agentstack: { headers: { 'X-Project-ID': '1' } } } },
  { accessToken: fixturePatJwt, baseUrl: 'https://agentstack.tech', projectId: 1 },
);
assert.equal(droppedEco.mcpServers.agentstack.headers['X-Project-ID'], '1');

const scrubbed = normalizeAgentstackMcpConfig(
  {
    mcpServers: {
      agentstack: {
        type: 'streamable-http',
        url: 'https://agentstack.tech/mcp',
        headers: { Authorization: 'Bearer x', 'X-Project-ID': '1' },
      },
    },
  },
  { baseUrl: 'https://agentstack.tech' },
);
assert.equal(scrubbed.cfg.mcpServers.agentstack.headers['X-Project-ID'], '1');
assert.equal(
  normalizeAgentstackMcpConfig(scrubbed.cfg, {
    baseUrl: 'https://agentstack.tech',
    projectId: 1444,
  }).cfg.mcpServers.agentstack.headers['X-Project-ID'],
  '1',
);
assert.equal(
  agentstackAuthHeaders({
    mcpServers: { agentstack: { headers: { Authorization: 'Bearer x', 'X-Project-ID': '1' } } },
  })['X-Project-ID'],
  '1',
);

assert.equal(
  extractMcpAction({
    tool: 'agentstack.execute',
    arguments: { params: { steps: [{ action: 'hosting.publish' }] } },
  }),
  'hosting.publish',
);

assert.equal(
  extractMcpAction({ params: { steps: [{ action: 'auth.login' }] } }),
  'auth.login',
);

assert.deepEqual(
  extractMcpExecuteSteps({
    arguments: {
      params: {
        steps: [{ action: 'auth.switch_project' }, { action: 'projects.get_stats' }],
      },
    },
  }),
  ['auth.switch_project', 'projects.get_stats'],
);

const prevDcr = process.env.AGENTSTACK_OAUTH_USE_DCR;
const prevId = process.env.AGENTSTACK_OAUTH_CLIENT_ID;
const prevSecret = process.env.AGENTSTACK_OAUTH_CLIENT_SECRET;
delete process.env.AGENTSTACK_OAUTH_USE_DCR;
delete process.env.AGENTSTACK_OAUTH_CLIENT_ID;
delete process.env.AGENTSTACK_OAUTH_CLIENT_SECRET;
try {
  const oc = await loadConfidentialClient();
  assert.equal(oc.source, 'builtin');
  assert.equal(oc.clientId, 'cursor-plugin');
  assert.equal(oc.clientSecret, null);
} finally {
  if (prevDcr !== undefined) process.env.AGENTSTACK_OAUTH_USE_DCR = prevDcr;
  if (prevId !== undefined) process.env.AGENTSTACK_OAUTH_CLIENT_ID = prevId;
  if (prevSecret !== undefined) process.env.AGENTSTACK_OAUTH_CLIENT_SECRET = prevSecret;
}

assert.equal(gateNeedsDeviceLogin('unsigned'), false);
assert.equal(gateNeedsDeviceLogin('unsigned', { includeUnsigned: true }), true);
assert.equal(gateNeedsDeviceLogin('placeholder'), true);
assert.equal(gateNeedsDeviceLogin('null_caps'), true);
assert.equal(gateNeedsDeviceLogin('ok'), false);
assert.equal(shouldAutoDeviceLogin('unsigned', { fromHook: true }), false);
assert.equal(
  shouldAutoDeviceLogin('unsigned', { fromHook: true, includeUnsigned: true }),
  true,
);
assert.equal(shouldAutoDeviceLogin('null_caps', { fromHook: false }), false);
assert.equal(shouldAutoDeviceLogin('null_caps', { fromHook: true, disable: true }), false);
assert.equal(shouldAutoDeviceLogin('null_caps', { fromHook: true }), true);
assert.equal(shouldAutoDeviceLogin('ok', { fromHook: true }), false);

const lockDir = await mkdtemp(join(tmpdir(), 'as-dlock-'));
try {
  assert.equal(await isDeviceLoginLockBusy(lockDir), false);
  const acquired = await beginDeviceLoginLock(lockDir);
  assert.equal(acquired.ok, true);
  assert.equal(await isDeviceLoginLockBusy(lockDir), true);
  const busy = await beginDeviceLoginLock(lockDir);
  assert.equal(busy.ok, false);
  await endDeviceLoginLock(lockDir);
  assert.equal(await isDeviceLoginLockBusy(lockDir), false);
  await writeFile(join(lockDir, PROJECT_PIN_FILENAME), '1\n', 'utf8');
  assert.equal(await readPinnedTenantProjectId(lockDir), null);
  await writeFile(join(lockDir, PROJECT_PIN_FILENAME), '1444\n', 'utf8');
  assert.equal(await readPinnedTenantProjectId(lockDir), 1444);
} finally {
  await rm(lockDir, { recursive: true, force: true });
}

console.log('OK   kernel catalog + mcpConfig contract');
