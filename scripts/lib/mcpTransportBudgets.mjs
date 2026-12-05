/**
 * Deadline constants mirrored from @agentstack/sdk/mcp budgets (W9-SDK-02 / W6-D4-01).
 * CI: audit-mcp-transport-retry-parity.mjs + audit-operator-mcp-cli timeout tests.
 */

export const MCP_SYNC_BATCH_CLIENT_TIMEOUT_MS = 130_000;
export const MCP_CLIENT_HEAVY_SYNC_TIMEOUT_MS = 195_000;

const HEAVY_ACTIONS = new Set([
  'agents.run',
  'agents.work_next',
  'bots.simulate',
  'knowledge.playground',
]);

export function isHeavyMcpAction(action) {
  const id = String(action || '');
  if (HEAVY_ACTIONS.has(id)) return true;
  if (id.startsWith('agents.plan_')) return true;
  return false;
}