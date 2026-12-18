#!/usr/bin/env node
/**
 * Wave 5 automated probes — MCP dedupe 0.4.16 (VERIFICATION_CHECKLIST §3 API slice).
 *
 * Auth planes (v16 MCP-OAUTH-004):
 * - **Connect (G-A174):** plugin mcp.json URL-only → user clicks Connect → /mcp/.well-known/oauth-*
 * - **Device Code:** /agentstack-authorize → POST /api/oauth2/device/authorize → /activate
 * This script probes anonymous MCP surface (tools/list, health) — not full OAuth round-trip.
 * Full Connect CI: `npm run audit:mcp-oauth-connect` + pytest oauth_connect_ci.
 *
 * Usage:
 *   node scripts/verify-mcp-surface-e2e.mjs
 *   AGENTSTACK_BASE_URL=https://agentstack.tech node scripts/verify-mcp-surface-e2e.mjs
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { agentstackAuthHeaders, pluginMcpOAuthError, pluginMcpPointerError } from '../plugins/agentstack/lib/plugin-kernel/mcpConfig.mjs';
import {
  evaluateMcpToolSurface,
  fetchMcpHealth,
  postToolsCallAuthGetProfile,
  postToolsCallExecuteAlias,
  postToolsList,
} from './lib/mcpSurfaceProbe.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_JSON = path.join(ROOT, 'plugins', 'agentstack', '.cursor-plugin', 'plugin.json');
const MCP = path.join(os.homedir(), '.cursor', 'mcp.json');
const BASE_URL = process.env.AGENTSTACK_BASE_URL || 'https://agentstack.tech';

let fails = 0;
function ok(msg) {
  console.log(`OK   ${msg}`);
}
function warn(msg) {
  console.warn(`WARN ${msg}`);
}
function fail(msg) {
  console.error(`FAIL ${msg}`);
  fails += 1;
}

const pj = JSON.parse(fs.readFileSync(PLUGIN_JSON, 'utf8'));
const ptrErr = pluginMcpPointerError(pj);
if (ptrErr) fail(`plugin.json: ${ptrErr}`);
else ok(`plugin.json mcpServers=${pj.mcpServers}`);

if (pj.version) ok(`plugin version ${pj.version}`);
else warn('plugin.json missing version');

const pluginMcp = path.join(ROOT, 'plugins', 'agentstack', 'mcp.json');
if (!fs.existsSync(pluginMcp)) fail('plugins/agentstack/mcp.json missing');
else {
  const mcpErr = pluginMcpOAuthError(JSON.parse(fs.readFileSync(pluginMcp, 'utf8')));
  if (mcpErr) fail(`plugin mcp.json: ${mcpErr}`);
  else ok('plugin mcp.json OAuth URL-only');
}

if (fs.existsSync(MCP)) {
  const cfg = JSON.parse(fs.readFileSync(MCP, 'utf8'));
  const servers = Object.keys(cfg.mcpServers || {});
  const agentstackKeys = servers.filter((k) => /agentstack/i.test(k));
  if (agentstackKeys.length === 0) warn('no agentstack* entry in ~/.cursor/mcp.json');
  else if (agentstackKeys.length === 1) ok(`~/.cursor/mcp.json: one agentstack server (${agentstackKeys[0]})`);
  else warn(`~/.cursor/mcp.json: ${agentstackKeys.length} agentstack* servers (${agentstackKeys.join(', ')}) — OK if one is dev-only`);

  const entry = cfg.mcpServers?.agentstack;
  if (entry?.tools) warn('mcpServers.agentstack.tools present — run diagnose-local.mjs --fix');
  else if (entry) ok('mcpServers.agentstack is lean (no tools key)');

  const authHdr = agentstackAuthHeaders(cfg);
  if (authHdr?.Authorization) {
    ok(
      'DUAL_SURFACE: Bearer in mcp.json does not auth plugin-agentstack-* — ' +
        'tools/list can pass while plugin namespace is unsigned; auth.get_profile below is the real probe.',
    );
  }
}

let listedSurfaceCount = null;
try {
  const tools = await postToolsList(BASE_URL);
  const verdict = evaluateMcpToolSurface(tools);
  listedSurfaceCount = tools.length;
  if (verdict.ok) ok(`tools/list: execute + read (optional discover), ${tools.length} tool(s) @ ${BASE_URL}`);
  else fail(`tools/list: ${verdict.reason}`);
} catch (e) {
  fail(`tools/list probe: ${e.message}`);
}

try {
  const h = await fetchMcpHealth(BASE_URL);
  if (
    h && Number.isInteger(Number(h.mcp_surface_tools)) &&
    listedSurfaceCount !== null && Number(h.mcp_surface_tools) === listedSurfaceCount
  ) ok(`GET /mcp/health mcp_surface_tools=${listedSurfaceCount} matches tools/list`);
  else if (h) warn(`GET /mcp/health mcp_surface_tools=${h.mcp_surface_tools ?? 'missing'} does not match tools/list count ${listedSurfaceCount ?? 'unknown'}`);
  else warn('GET /mcp/health unreachable');
} catch {
  warn('GET /mcp/health probe failed');
}

if (fs.existsSync(MCP)) {
  const auth = agentstackAuthHeaders(JSON.parse(fs.readFileSync(MCP, 'utf8')));
  if (!auth) warn('skip tools/call alias probe — no auth in ~/.cursor/mcp.json');
  else {
    try {
      await postToolsCallAuthGetProfile(BASE_URL, auth);
      ok('tools/call auth.get_profile — operator session OK');
    } catch (e) {
      fail(`MCP session probe (auth.get_profile): ${e.message}`);
    }
    try {
      await postToolsCallExecuteAlias(BASE_URL, auth);
      ok('tools/call agentstack_execute (Postel alias) succeeds');
    } catch (e) {
      warn(`tools/call alias probe: ${e.message}`);
    }
  }
}

console.log(`\nsummary: failed=${fails}`);
if (fails) {
  console.log('\nHuman UI (cannot automate): Reload Window → plugin AgentStack MCP appears; click Connect (no empty Bearer).');
  process.exit(1);
}
console.log('\nAPI slice PASS. Human: Reload Window — plugin MCP should appear; click Connect if needed.');
process.exit(0);
