/**
 * SoT mirror: agentstack-unified-sdk/packages/core/src/mcp/mcpHeavyActions.snapshot.json
 * Keep in sync via repo `npm run sync:mcp-heavy-actions`.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dir = dirname(fileURLToPath(import.meta.url));

function loadSnapshot() {
  const rel = join(
    __dir,
    '../../../../agentstack-unified-sdk/packages/core/src/mcp/mcpHeavyActions.snapshot.json',
  );
  const raw = readFileSync(rel, 'utf8');
  return JSON.parse(raw);
}

const snapshot = loadSnapshot();

const HEAVY_ACTIONS = new Set(snapshot.actions || []);
const HEAVY_PREFIXES = snapshot.prefixes || [];
const CPU_HEAVY = new Set(snapshot.cpu_heavy_actions || []);

export function isHeavyMcpAction(action) {
  const id = String(action || '').trim();
  if (!id) return false;
  if (HEAVY_ACTIONS.has(id)) return true;
  if (CPU_HEAVY.has(id)) return true;
  if (HEAVY_PREFIXES.some((prefix) => id.startsWith(prefix))) return true;
  if (id.startsWith('agents.plan_')) return true;
  if (id === 'agents.work_next') return true;
  return false;
}