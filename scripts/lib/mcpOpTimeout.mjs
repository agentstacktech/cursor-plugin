import {
  MCP_CLIENT_HEAVY_SYNC_TIMEOUT_MS,
  MCP_SYNC_BATCH_CLIENT_TIMEOUT_MS,
  isHeavyMcpAction,
} from './mcpTransportBudgets.mjs';

/** Default HTTP timeouts for operator MCP CLI (agents + CI). */

export function defaultOperatorTimeoutMs() {
  return Math.max(
    15_000,
    Number(process.env.AGENTSTACK_MCP_OP_TIMEOUT_MS || MCP_SYNC_BATCH_CLIENT_TIMEOUT_MS),
  );
}

export function heavyOperatorTimeoutMs() {
  return Math.max(
    30_000,
    Number(process.env.AGENTSTACK_MCP_HEAVY_TIMEOUT_MS || MCP_CLIENT_HEAVY_SYNC_TIMEOUT_MS),
  );
}

/** agents.work_next / heavy sync execute steps */
export function timeoutMsForAction(action) {
  const id = String(action || '');
  if (isHeavyMcpAction(id)) {
    return heavyOperatorTimeoutMs();
  }
  if (id.startsWith('diagnostics.reports.backlog')) {
    return Math.max(defaultOperatorTimeoutMs(), 60_000);
  }
  if (id.startsWith('bots.bus.inbox') || id === 'bots.bus.ack' || id === 'bots.bus.reply') {
    return Math.max(
      20_000,
      Number(process.env.AGENTSTACK_MCP_INTAKE_INBOX_TIMEOUT_MS || 90_000),
    );
  }
  if (id === 'bots.bus.whoami') {
    return Math.max(20_000, 45_000);
  }
  return defaultOperatorTimeoutMs();
}

/** Max timeout across batch steps (never unbounded when callers omit opts.timeoutMs). */
export function batchTimeoutMs(batch) {
  const steps = batch?.steps;
  if (!Array.isArray(steps) || steps.length === 0) {
    return defaultOperatorTimeoutMs();
  }
  let max = defaultOperatorTimeoutMs();
  for (const step of steps) {
    if (step?.action) {
      max = Math.max(max, timeoutMsForAction(step.action));
    }
  }
  return max;
}