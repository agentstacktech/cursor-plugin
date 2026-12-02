/**
 * User-visible MCP operator auth playbook for IDE agents.
 * Genetic: repo.plugins.oauth_device_code.gen1
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn, exec } from 'node:child_process';
import { homedir, platform } from 'node:os';
import { readDeviceLoginLock } from '../../plugins/agentstack/lib/plugin-kernel/deviceCodeClient.mjs';
import { deviceCodeActivateUrl } from '../../plugins/agentstack/lib/plugin-kernel/deviceCodeClient.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CURSOR_DIR = path.join(homedir(), '.cursor');
const DEVICE_SCRIPT = path.join(
  ROOT,
  'plugins',
  'agentstack',
  'hooks',
  'scripts',
  'device-code.mjs',
);

export function defaultBaseUrl() {
  return process.env.AGENTSTACK_BASE_URL || 'https://agentstack.tech';
}

export function mcpOperatorUrls(baseUrl = defaultBaseUrl()) {
  const base = String(baseUrl).replace(/\/$/, '');
  return {
    base,
    mcp_connect: `${base}/mcp/connect`,
    login: `${base}/login`,
    activate: `${base}/activate`,
    device_authorize_api: `${base}/api/oauth2/device/authorize`,
  };
}

export function deviceCodeCliCommand({ scopePreset = 'full' } = {}) {
  const rel = path
    .relative(process.cwd(), DEVICE_SCRIPT)
    .split(path.sep)
    .join('/');
  const cmd = `node "${DEVICE_SCRIPT}" --scope-preset=${scopePreset}`;
  const repoRoot = path.resolve(ROOT, '..', '..');
  return {
    abs: cmd,
    from_repo_root: `node provided_plugins/cursor-plugin/plugins/agentstack/hooks/scripts/device-code.mjs --scope-preset=${scopePreset}`,
    slash: '/agentstack-authorize',
    mcp_execute_probe:
      'node provided_plugins/cursor-plugin/scripts/mcp-execute.mjs auth.get_profile',
    repo_root: repoRoot,
  };
}

export function openBrowser(url) {
  const u = String(url || '').trim();
  if (!u) return false;
  const cmd =
    platform() === 'win32'
      ? `start "" "${u}"`
      : platform() === 'darwin'
        ? `open "${u}"`
        : `xdg-open "${u}"`;
  try {
    exec(cmd);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {{ detached?: boolean, scopePreset?: string, headless?: boolean }} opts
 */
export function spawnDeviceCodeLogin(opts = {}) {
  if (!fs.existsSync(DEVICE_SCRIPT)) {
    return { ok: false, error: `missing ${DEVICE_SCRIPT}` };
  }
  const args = [`--scope-preset=${opts.scopePreset || 'full'}`];
  if (opts.headless) args.push('--headless');
  const child = spawn(process.execPath, [DEVICE_SCRIPT, ...args], {
    cwd: ROOT,
    detached: Boolean(opts.detached),
    stdio: opts.detached ? 'ignore' : 'inherit',
    windowsHide: false,
  });
  if (opts.detached && child.unref) child.unref();
  return { ok: true, pid: child.pid, script: DEVICE_SCRIPT, args };
}

/**
 * @param {{
 *   scenario?: 'unsigned'|'expired'|'dual_surface'|'bridge_ok',
 *   baseUrl?: string,
 *   lock?: object|null,
 * }} input
 */
export async function buildAgentAuthCard(input = {}) {
  const baseUrl = input.baseUrl || defaultBaseUrl();
  const urls = mcpOperatorUrls(baseUrl);
  const cli = deviceCodeCliCommand();
  let lock = input.lock;
  if (lock === undefined) {
    lock = await readDeviceLoginLock(CURSOR_DIR);
  }
  const pendingActivate =
    lock?.verification_uri ||
    (lock?.user_code ? deviceCodeActivateUrl(baseUrl, lock.user_code) : null);
  const scenario = input.scenario || 'unsigned';
  const human = [];
  const agent = [];

  human.push(
    '**Plugin OAuth (CallDynamicTool):** Cursor → Settings → MCP → **AgentStack** → **Connect** → sign in at ' +
      `[${urls.mcp_connect}](${urls.mcp_connect})` +
      ' → **Developer: Reload Window**.',
  );
  human.push(
    '**Device Code (hooks + mcp-execute):** run `/agentstack-authorize` in chat, or wait while the agent starts the CLI flow below. Open ' +
      `[${urls.activate}](${urls.activate})` +
      ' and enter the **user code** when prompted.',
  );
  if (pendingActivate && lock?.user_code) {
    human.unshift(
      `**Approve now:** open [${pendingActivate}](${pendingActivate}) — code **${lock.user_code}** (Device Code already in progress).`,
    );
  }

  agent.push(`Run: ${cli.mcp_execute_probe}`);
  agent.push(`Or start Device Code: ${cli.from_repo_root}`);
  if (scenario === 'dual_surface') {
    agent.push(
      'DUAL_SURFACE: mcp-execute works; plugin-agentstack-* needs Connect (G-A174) + Reload — or keep using mcp-execute for WG.',
    );
  }
  if (pendingActivate) {
    agent.push(`Open in browser for user: ${pendingActivate}`);
  } else {
    agent.push(`User browser fallback: ${urls.mcp_connect}`);
  }

  return {
    scenario,
    urls,
    pending_device_code: pendingActivate
      ? {
          activate_url: pendingActivate,
          user_code: lock?.user_code || null,
          pid: lock?.pid || null,
        }
      : null,
    tell_user: human,
    agent_run: agent,
    cli,
    do_not: ['mcp_auth', 'retry unsigned plugin-agentstack-* without Connect or bridge'],
  };
}

/**
 * Pretty print for terminal + agent chat copy-paste.
 */
export async function printAgentAuthPlaybook(input = {}) {
  const card = await buildAgentAuthCard(input);
  const { urls } = card;
  console.log('\n=== AgentStack MCP — operator auth (paste for user) ===\n');
  for (const line of card.tell_user) {
    console.log(line.replace(/\*\*/g, ''));
    console.log('');
  }
  console.log('--- Links ---');
  console.log(`Connect (OAuth):  ${urls.mcp_connect}`);
  console.log(`Activate (code):  ${urls.activate}`);
  console.log(`Login:            ${urls.login}`);
  if (card.pending_device_code?.activate_url) {
    console.log(`Pending approve:  ${card.pending_device_code.activate_url}`);
    if (card.pending_device_code.user_code) {
      console.log(`User code:        ${card.pending_device_code.user_code}`);
    }
  }
  console.log('\n--- Agent (run in repo) ---');
  for (const line of card.agent_run) {
    console.log(`  ${line}`);
  }
  console.log('\n=== end playbook ===\n');
  return card;
}