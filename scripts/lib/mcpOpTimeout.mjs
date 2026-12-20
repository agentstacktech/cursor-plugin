import {
  MCP_CLIENT_HEAVY_SYNC_TIMEOUT_MS,
  MCP_SYNC_BATCH_CLIENT_TIMEOUT_MS,
  isHeavyMcpAction,
  resolveMcpSyncBatchClientTimeoutMs,
} from './mcpTransportBudgets.mjs';

export { resolveMcpSyncBatchClientTimeoutMs };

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

const LIGHT_PROBE_ACTIONS = new Set([
  'system.ping',
  'auth.get_profile',
  'auth.me',
  'discovery.list',
  // Lite graph contour polls (not in heavy snapshot — avoid 195s budget on meta-only reads).
  'agents.graph_health_meta',
  'agents.plan_graph_limits_snapshot',
]);

function lightProbeTimeoutMs() {
  return Math.max(
    15_000,
    Number(process.env.AGENTSTACK_MCP_PROBE_TIMEOUT_MS || 45_000),
  );
}

/** One-shot bus notify / reply / send / ack (not inbox polling). */
export function busNotifyTimeoutMs() {
  return Math.max(
    15_000,
    Number(process.env.AGENTSTACK_MCP_BUS_NOTIFY_TIMEOUT_MS || 45_000),
  );
}

function busInboxPollTimeoutMs() {
  return Math.max(
    20_000,
    Number(process.env.AGENTSTACK_MCP_INTAKE_INBOX_TIMEOUT_MS || 90_000),
  );
}

const BUS_NOTIFY_ACTIONS = new Set([
  'bots.bus.reply',
  'bots.bus.send',
  'bots.bus.ask',
  'bots.bus.ack',
]);

/** agents.work_next / heavy sync execute steps */
export function timeoutMsForAction(action) {
  const id = String(action || '');
  if (LIGHT_PROBE_ACTIONS.has(id)) {
    return lightProbeTimeoutMs();
  }
  if (isHeavyMcpAction(id)) {
    return heavyOperatorTimeoutMs();
  }
  if (id.startsWith('diagnostics.reports.backlog')) {
    return Math.max(
      heavyOperatorTimeoutMs(),
      Number(process.env.AGENTSTACK_MCP_BACKLOG_TIMEOUT_MS || 120_000),
    );
  }
  if (id === 'diagnostics.report_get' || id === 'diagnostics.report_list') {
    return Math.max(20_000, 60_000);
  }
  if (id === 'diagnostics.report_update') {
    return Math.max(
      heavyOperatorTimeoutMs(),
      Number(process.env.AGENTSTACK_MCP_REPORT_UPDATE_TIMEOUT_MS || 120_000),
    );
  }
  if (
    id === 'diagnostics.reports.backfill_refs_from_links' ||
    id === 'diagnostics.reports.reconcile_open_manifest' ||
    id.startsWith('diagnostics.reports.reconcile')
  ) {
    return Math.max(
      heavyOperatorTimeoutMs(),
      Number(process.env.AGENTSTACK_MCP_REPORT_BACKFILL_TIMEOUT_MS || 240_000),
    );
  }
  if (BUS_NOTIFY_ACTIONS.has(id)) {
    return busNotifyTimeoutMs();
  }
  if (id.startsWith('bots.bus.inbox')) {
    return busInboxPollTimeoutMs();
  }
  if (id === 'bots.bus.whoami') {
    return Math.max(20_000, 45_000);
  }
  if (id === 'agents.plan_patch' || id === 'agents.plan_cleanup_apply') {
    return heavyOperatorTimeoutMs();
  }
  return defaultOperatorTimeoutMs();
}

/** Max timeout across batch steps (never unbounded when callers omit opts.timeoutMs). */
export function batchTimeoutMs(batch) {
  const steps = batch?.steps;
  if (!Array.isArray(steps) || steps.length === 0) {
    return defaultOperatorTimeoutMs();
  }
  let max = 15_000;
  for (const step of steps) {
    if (step?.action) {
      max = Math.max(max, timeoutMsForAction(step.action));
    }
  }
  return max;
}