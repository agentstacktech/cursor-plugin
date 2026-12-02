#!/usr/bin/env node
/**
 * Start or explain MCP operator auth for IDE agents (links + optional Device Code spawn).
 *
 * Usage:
 *   node scripts/mcp-auth-start.mjs              # print playbook (pending lock if any)
 *   node scripts/mcp-auth-start.mjs --json       # machine-readable card
 *   node scripts/mcp-auth-start.mjs --device-code   # spawn Device Code (opens browser)
 *   node scripts/mcp-auth-start.mjs --open-pending # open Activate URL from lock only
 *   node scripts/mcp-auth-start.mjs --dual-surface
 */
import {
  buildAgentAuthCard,
  printAgentAuthPlaybook,
  spawnDeviceCodeLogin,
  openBrowser,
  defaultBaseUrl,
} from './lib/mcpAuthAgentPlaybook.mjs';
import {
  describeAgentstackAuthGate,
  describeAgentstackMcpAuth,
} from '../plugins/agentstack/lib/plugin-kernel/mcpConfig.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const MCP_PATH = path.join(os.homedir(), '.cursor', 'mcp.json');

function parseArgv(argv) {
  return {
    json: argv.includes('--json'),
    deviceCode: argv.includes('--device-code'),
    openPending: argv.includes('--open-pending'),
    dualSurface: argv.includes('--dual-surface'),
    headless: argv.includes('--headless'),
    help: argv.includes('--help') || argv.includes('-h'),
  };
}

function detectScenario(cfg, flags) {
  if (flags.dualSurface) return 'dual_surface';
  const gate = describeAgentstackAuthGate(cfg);
  const claims = describeAgentstackMcpAuth(cfg);
  if (gate.kind === 'ok' && claims.jwtType === 'user_api_key') return 'dual_surface';
  if (gate.kind === 'ok') return 'bridge_ok';
  if (gate.kind === 'expired_pat') return 'expired';
  return 'unsigned';
}

async function main() {
  const flags = parseArgv(process.argv.slice(2));
  if (flags.help) {
    console.log(`mcp-auth-start — print Connect/Activate URLs and optionally spawn Device Code.
Flags: --json --device-code --open-pending --dual-surface --headless`);
    process.exit(0);
  }

  let cfg = null;
  try {
    cfg = JSON.parse(fs.readFileSync(MCP_PATH, 'utf8'));
  } catch {
    cfg = null;
  }

  const scenario = cfg ? detectScenario(cfg, flags) : 'unsigned';
  const card = await buildAgentAuthCard({
    scenario,
    baseUrl: defaultBaseUrl(),
  });

  if (flags.openPending) {
    const url = card.pending_device_code?.activate_url;
    if (url) {
      openBrowser(url);
      console.log(`Opened: ${url}`);
      if (card.pending_device_code.user_code) {
        console.log(`User code: ${card.pending_device_code.user_code}`);
      }
    } else {
      console.error('No pending Device Code lock — run with --device-code');
      process.exit(1);
    }
    return;
  }

  if (flags.deviceCode) {
    if (card.pending_device_code?.activate_url) {
      openBrowser(card.pending_device_code.activate_url);
      console.log('Device Code already running — opened pending Activate URL.');
      console.log(`  ${card.pending_device_code.activate_url}`);
      if (card.pending_device_code.user_code) {
        console.log(`  Code: ${card.pending_device_code.user_code}`);
      }
      console.log('  Wait for approval, then Reload Window and mcp-execute auth.get_profile');
      return;
    }
    const spawned = spawnDeviceCodeLogin({
      detached: false,
      headless: flags.headless,
    });
    if (!spawned.ok) {
      console.error(spawned.error);
      process.exit(1);
    }
    console.log(`Device Code started (pid ${spawned.pid}). Follow terminal output for Activate URL.`);
    return;
  }

  if (flags.json) {
    console.log(JSON.stringify(card, null, 2));
    return;
  }

  await printAgentAuthPlaybook({ scenario, baseUrl: defaultBaseUrl() });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});