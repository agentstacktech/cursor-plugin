/**
 * W9-SDK-04: operator CLI transport defers deadline/retry SoT to shared budgets module.
 * Full `@agentstack/sdk/mcp` execute lives in the unified SDK; plugin kernel wraps HTTP.
 */
export {
  MCP_CLIENT_HEAVY_SYNC_TIMEOUT_MS,
  MCP_SYNC_BATCH_CLIENT_TIMEOUT_MS,
  isHeavyMcpAction,
} from './mcpTransportBudgets.mjs';