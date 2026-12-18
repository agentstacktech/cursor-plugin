/**
 * Keep Cursor marketplace/cache plugin copies aligned with local SoT auth slice.
 * Stale hooks/kernel → plugin-agentstack-* shows 0 tools until Reload.
 * Gene: repo.plugins.hooks.contract.gen1
 */

import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const AUTH_SLICE_REL = [
  'hooks/hooks.json',
  'hooks/scripts/session-start.mjs',
  'hooks/scripts/device-code.mjs',
  'lib/plugin-kernel/mcpConfig.mjs',
  'lib/plugin-kernel/pluginMcpRuntimeSync.mjs',
  'lib/plugin-kernel/deviceCodeClient.mjs',
  'lib/plugin-kernel/authSliceSync.mjs',
  '.cursor-plugin/plugin.json',
  'mcp.json',
  'assets/icon.png',
  'assets/logo.png',
  'commands/agentstack-authorize.md',
  'rules/agentstack-prefer.mdc',
  'skills/agentstack-auth-rbac/SKILL.md',
];

const CURSOR_PLUGINS = path.join(os.homedir(), '.cursor', 'plugins');

function samePath(a, b) {
  try {
    return fsSync.realpathSync(a) === fsSync.realpathSync(b);
  } catch {
    return path.resolve(a) === path.resolve(b);
  }
}

/**
 * Local dev tree mirrored by install-local.mjs (not scanned as a marketplace plugin).
 * @returns {string|null}
 */
export function resolveAuthSliceSoTRoot() {
  const tree = path.join(CURSOR_PLUGINS, 'local', '.agentstack-tree', 'plugins', 'agentstack');
  if (fsSync.existsSync(path.join(tree, 'hooks', 'hooks.json'))) {
    return tree;
  }
  const junction = path.join(CURSOR_PLUGINS, 'local', 'agentstack');
  if (fsSync.existsSync(path.join(junction, 'hooks', 'hooks.json'))) {
    return junction;
  }
  return null;
}

/**
 * @param {string} cursorPluginsDir
 * @returns {string[]}
 */
export function discoverAgentstackPluginCacheRoots(cursorPluginsDir = CURSOR_PLUGINS) {
  const roots = new Set();
  if (!fsSync.existsSync(cursorPluginsDir)) return [];

  function walk(dir) {
    let entries;
    try {
      entries = fsSync.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules' || ent.name === '.git') continue;
        walk(full);
      } else if (ent.name === 'hooks.json' && full.replace(/\\/g, '/').toLowerCase().includes('agentstack')) {
        roots.add(path.dirname(path.dirname(full)));
      }
    }
  }
  walk(cursorPluginsDir);
  return [...roots];
}

/**
 * @param {string} soTRoot
 * @param {string} targetRoot
 * @param {{ write?: boolean }} [opts]
 * @returns {Promise<{ drifted: boolean, synced: string[] }>}
 */
export async function syncAuthSliceBetweenRoots(soTRoot, targetRoot, { write = false } = {}) {
  if (!soTRoot || !targetRoot || samePath(soTRoot, targetRoot)) {
    return { drifted: false, synced: [] };
  }
  const synced = [];
  let drifted = false;
  for (const rel of AUTH_SLICE_REL) {
    const src = path.join(soTRoot, rel);
    const dest = path.join(targetRoot, rel);
    if (!fsSync.existsSync(src)) continue;
    const a = await fs.readFile(src);
    let b = null;
    try {
      b = await fs.readFile(dest);
    } catch {
      drifted = true;
    }
    if (b && a.equals(b)) continue;
    drifted = true;
    if (write) {
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, a);
      synced.push(rel);
    }
  }
  return { drifted, synced };
}

/**
 * Best-effort repair from sessionStart hook (runs inside cached plugin copy).
 * @returns {Promise<{ repaired: boolean, synced: string[] }>}
 */
export async function maybeRepairAuthSliceDriftFromHook() {
  const soT = resolveAuthSliceSoTRoot();
  if (!soT) return { repaired: false, synced: [] };
  const allSynced = [];
  let anyDrift = false;
  for (const root of discoverAgentstackPluginCacheRoots()) {
    const { drifted, synced } = await syncAuthSliceBetweenRoots(soT, root, { write: true });
    if (drifted) anyDrift = true;
    allSynced.push(...synced);
  }
  return { repaired: anyDrift && allSynced.length > 0, synced: allSynced };
}
