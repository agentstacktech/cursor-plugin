/**
 * Deadline constants mirrored from @agentstack/sdk/mcp budgets (W9-SDK-02 / W6-D4-01).
 * CI: audit-mcp-transport-retry-parity.mjs + audit-operator-mcp-cli timeout tests.
 */

/** Mirrors `MCP_SYNC_BATCH_LANE_MS_DEFAULT` in packages/core/src/mcp/budgets.ts */
export const MCP_SYNC_BATCH_LANE_MS_DEFAULT = 120_000;

/** Lane + 10s slack — mirrors SDK `MCP_SYNC_BATCH_CLIENT_TIMEOUT_MS`. */
export const MCP_SYNC_BATCH_CLIENT_TIMEOUT_MS =
  MCP_SYNC_BATCH_LANE_MS_DEFAULT + 10_000;

/** Mirrors SDK `MCP_CLIENT_HEAVY_SYNC_TIMEOUT_MS`. */
export const MCP_CLIENT_HEAVY_SYNC_TIMEOUT_MS = 195_000;

export { isHeavyMcpAction } from './mcpHeavyActionsSnapshot.mjs';

/**
 * Mirrors SDK ``resolveMcpSyncBatchClientTimeoutMs`` (P-C1 deadline spine).
 * @param {Record<string, unknown> | null | undefined} discoveryOrActions
 */
export function resolveMcpSyncBatchClientTimeoutMs(discoveryOrActions) {
  const budget =
    discoveryOrActions &&
    typeof discoveryOrActions === 'object' &&
    discoveryOrActions.execute_budget &&
    typeof discoveryOrActions.execute_budget === 'object'
      ? discoveryOrActions.execute_budget
      : undefined;
  const laneMs =
    (typeof budget?.timeout_ms === 'number' && budget.timeout_ms > 0
      ? budget.timeout_ms
      : undefined) ??
    (typeof budget?.sync_lane_ms === 'number' && budget.sync_lane_ms > 0
      ? budget.sync_lane_ms
      : undefined) ??
    MCP_SYNC_BATCH_LANE_MS_DEFAULT;
  return laneMs + 10_000;
}