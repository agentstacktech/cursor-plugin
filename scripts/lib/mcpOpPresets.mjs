/**
 * In-memory MCP batches for operator CLI — no deploy/logs/*.json required.
 * Gene: repo.plugins.hooks.contract.gen1 · shared.diagnostics.report_ingest.gen1
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  compactWorkNextParams,
  wgOperatorHandoffPlanStep,
  workNextParamsFromOperatorTail,
} from './mcpWgPresets.mjs';

const INTAKE_ARTIFACT_MAX_AGE_MS = 45 * 60 * 1000;

export const OPERATOR_HANDLES = ['cursor-ops', 'cursor-deploy'];

/**
 * Collapse legacy AGENTSTACK_MCP_INTAKE_* env combos to three operator presets.
 * @param {'fast'|'full'|'shed'|string} preset
 */
export function applyMcpIntakePreset(preset) {
  const p = String(preset || '').trim().toLowerCase();
  if (!p || p === 'default') return;
  if (p === 'fast') {
    process.env.AGENTSTACK_MCP_INTAKE_SKIP_INBOX = '1';
    process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_WHEN_ORPHAN_ZERO = '1';
    return;
  }
  if (p === 'full') {
    process.env.AGENTSTACK_MCP_INTAKE_FULL_BACKLOG = '1';
    process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_WHEN_ORPHAN_ZERO = '0';
    process.env.AGENTSTACK_MCP_INTAKE_WG_EVERY_POLL = '1';
    process.env.AGENTSTACK_MCP_INTAKE_CONSISTENCY = '1';
    return;
  }
  if (p === 'shed') {
    process.env.AGENTSTACK_MCP_INTAKE_SKIP_INBOX = '1';
    process.env.AGENTSTACK_MCP_INTAKE_TAIL_REPORTS_ONLY = '1';
    process.env.AGENTSTACK_MCP_INTAKE_BACKLOG_REPAIR = '0';
    return;
  }
  throw new Error(`unknown intake preset: ${p} (use fast, full, or shed)`);
}

const INBOX_PARAMS = {
  reply_for_scope: 'pending',
  include_messages: false,
  limit: 8,
  messages_limit: 3,
};

export function operatorBatchOptions(trace) {
  return {
    stopOnError: true,
    execution_intent: 'direct',
    operator_trace: trace,
  };
}

function intakeOptions(goal) {
  return operatorBatchOptions(goal);
}

/** Tail survives plan_get flakes — backlog_summary + work_next still run (Phase 0 SoT). */
function intakeTailBatchOptions(goal) {
  return {
    execution_intent: 'direct',
    operator_trace: goal,
    continueOnError: true,
  };
}

/**
 * Phase 0 backlog bulkhead: manifest-only walk + NeuroCache (manifest_revision key on server).
 * @param {number} pid
 * @param {Record<string, unknown>} [extra]
 */
function intakeWantsManifestOnlyBacklog() {
  const fast = String(process.env.AGENTSTACK_MCP_INTAKE_MANIFEST_ONLY || '')
    .trim()
    .toLowerCase();
  return fast === '1' || fast === 'true' || fast === 'yes';
}

function intakeWantsFullBacklog() {
  const full = String(process.env.AGENTSTACK_MCP_INTAKE_FULL_BACKLOG || '')
    .trim()
    .toLowerCase();
  // Default Phase-0: manifest slice (~1–2s tail). Full cross-audit: AGENTSTACK_MCP_INTAKE_FULL_BACKLOG=1
  // (see docs/operations/PLATFORM_INTAKE_MCP_POLL.md).
  return full === '1' || full === 'true' || full === 'yes';
}

/** Dry-run ingest aligns with intake backlog SoT (full audit unless MANIFEST_ONLY=1). */
export function ingestOrphansParams(pid, extra = {}) {
  const full = intakeWantsFullBacklog();
  return {
    project_id: pid,
    dry_run: true,
    manifest_only: !full,
    limit: 20,
    ...extra,
  };
}

export function intakeBacklogSummaryParams(pid, extra = {}) {
  const full = intakeWantsFullBacklog();
  return {
    project_id: pid,
    force_refresh: false,
    manifest_only: !full,
    limit: full ? 200 : 50,
    ...extra,
  };
}

/** @param {number} pid */
export function platformIntakeWhoamiBatch(pid = 1) {
  return {
    context: { project_id: pid },
    options: intakeOptions('mcp-op intake whoami'),
    steps: [{ id: 'whoami', action: 'bots.bus.whoami', params: { project_id: pid } }],
  };
}

/** Whoami + inbox in one HTTP flight (default phased intake). */
export function platformIntakeWhoamiInboxBatch(pid = 1) {
  return {
    context: { project_id: pid },
    options: intakeOptions('mcp-op intake whoami+inbox'),
    steps: [
      { id: 'whoami', action: 'bots.bus.whoami', params: { project_id: pid } },
      {
        id: 'inbox',
        action: 'bots.bus.inbox_operator_intake',
        params: { project_id: pid, ...INBOX_PARAMS },
      },
    ],
  };
}

/** @param {number} pid */
export function platformIntakeInboxBatch(pid = 1) {
  return {
    context: { project_id: pid },
    options: intakeOptions('mcp-op intake inbox'),
    steps: [
      {
        id: 'inbox',
        action: 'bots.bus.inbox_operator_intake',
        params: { project_id: pid, ...INBOX_PARAMS },
      },
    ],
  };
}

/**
 * Plan + backlog + work_next (after inbox or skip).
 * Default intake uses one HTTP execute so the server can apply mcp_graph_prefetch / WG batch stamp.
 *
 * Operator heavy-batch SoT (post Phase 0): plan_get → plan_reclaim_stale dry_run=true → agents.graph_health
 * (not plan_reclaim_stale mutate + diagnostics.consistency.scan on observe polls).
 */
// Orphan panel: work_next expand=orphan_backlog_top3 (default intake tail wg). Skip backlog_summary
// when orphan_count has been 0 on recent polls; full audit remains SoT when env unset.
function intakeWantsFullBacklogEveryPoll() {
  const v = String(process.env.AGENTSTACK_MCP_INTAKE_FULL_BACKLOG_EVERY_POLL || '')
    .trim()
    .toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

function intakeRecentArtifactOrphanZero() {
  const opt = String(process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_WHEN_ORPHAN_ZERO || '1')
    .trim()
    .toLowerCase();
  if (opt === '0' || opt === 'false' || opt === 'no') return false;
  // FULL_BACKLOG widens slice when backlog runs; skip-on-zero still applies unless forced every poll.
  if (intakeWantsFullBacklog() && intakeWantsFullBacklogEveryPoll()) return false;
  try {
    const path = join(process.cwd(), 'docs', '_generated', 'bus_intake_latest.json');
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    const polled = Date.parse(String(raw.polled_at || ''));
    if (!Number.isFinite(polled) || Date.now() - polled > INTAKE_ARTIFACT_MAX_AGE_MS) {
      return false;
    }
    const orphan = raw.orphan_backlog?.orphan_count;
    return orphan === 0;
  } catch {
    return false;
  }
}

export function intakeTailSkipsBacklogSummary() {
  const v = String(process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY || '').trim().toLowerCase();
  if (v === '1' || v === 'true' || v === 'yes') return true;
  // Full audit must include backlog_summary even when last artifact showed orphan_count=0.
  if (intakeWantsFullBacklog()) return false;
  return intakeRecentArtifactOrphanZero();
}

function intakeRecentArtifactReportsClear() {
  const opt = String(process.env.AGENTSTACK_MCP_INTAKE_SKIP_WG_WHEN_CLEAR ?? '1')
    .trim()
    .toLowerCase();
  if (opt === '0' || opt === 'false' || opt === 'no') return false;
  const every = String(process.env.AGENTSTACK_MCP_INTAKE_WG_EVERY_POLL || '')
    .trim()
    .toLowerCase();
  if (every === '1' || every === 'true' || every === 'yes') return false;
  if (intakeWantsFullBacklog() && intakeWantsFullBacklogEveryPoll()) return false;
  try {
    const path = join(process.cwd(), 'docs', '_generated', 'bus_intake_latest.json');
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    const polled = Date.parse(String(raw.polled_at || ''));
    if (!Number.isFinite(polled) || Date.now() - polled > INTAKE_ARTIFACT_MAX_AGE_MS) {
      return false;
    }
    const ob = raw.orphan_backlog || {};
    const orphan = ob.orphan_count;
    const open = ob.open_count;
    if (orphan !== 0 || open !== 0) return false;
    const wg = readArtifactPlanWorkGraphPressure(raw);
    if (wg) return false;
    return true;
  } catch {
    return false;
  }
}

function countsByStatusPressure(counts, extra = {}) {
  if (!counts || typeof counts !== 'object') counts = {};
  const blocked = Number(counts.blocked || 0);
  const pending = Number(counts.pending || 0);
  const ready = Number(counts.ready || 0);
  const inProgress = Number(counts.in_progress || 0);
  const wip = Number(extra.wip || 0);
  return blocked > 0 || pending > 0 || ready > 0 || wip > 0 || inProgress > 0;
}

/** When WG has blocked/wip/in_progress pressure, keep work_next on intake tail even if reports are clear. */
export function readArtifactPlanWorkGraphPressure(raw) {
  try {
    const steps = raw?.execute?.steps ?? raw?.steps ?? [];
    for (const s of steps) {
      const summary = s?.result?.data?.summary ?? s?.summary ?? s?.result?.data ?? {};
      const counts =
        summary.summary?.counts_by_status ??
        summary.counts_by_status ??
        s?.result?.data?.counts_by_status ??
        {};
      if (countsByStatusPressure(counts, { wip: summary.summary?.wip ?? summary.wip })) {
        return true;
      }
    }
    const plan = raw?.plan_summary?.counts_by_status ?? raw?.counts_by_status;
    if (countsByStatusPressure(plan)) return true;
  } catch {
    /* ignore */
  }
  return false;
}

/** Omit rank_only work_next on intake tail when last artifact shows zero open + zero orphan. */
export function intakeTailSkipsWorkNext() {
  const force = String(process.env.AGENTSTACK_MCP_INTAKE_SKIP_WG || '').trim().toLowerCase();
  if (force === '1' || force === 'true' || force === 'yes') return true;
  if (force === '0' || force === 'false' || force === 'no') return false;
  return intakeRecentArtifactReportsClear();
}

function intakeSkipBacklogSummary() {
  return intakeTailSkipsBacklogSummary();
}

/** Full intake / nightly: append lite consistency scan (not default fast poll). */
function intakeWantsConsistencyScan() {
  const v = String(process.env.AGENTSTACK_MCP_INTAKE_CONSISTENCY || '')
    .trim()
    .toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

/** Optional fourth tail step: dry_run ingest reuses batch backlog stash (flow validation). */
export function intakeIngestDryRunProbeEnabled() {
  const v = String(process.env.AGENTSTACK_MCP_INTAKE_INGEST_PROBE || '')
    .trim()
    .toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

/**
 * W0-5: orphan expand replaces backlog_summary when both run in one batch (stash hit).
 * When backlog tail is skipped (orphan zero streak), omit expand — otherwise work_next
 * loads full audit without batch stash (~6–10s tail regression).
 */
export function intakeWorkNextParams(pid) {
  // Phase 0 is observe-only. intake_only defers agents.plan_reclaim_stale.
  const defer = { intake_only: true };
  if (intakeSkipBacklogSummary()) {
    return compactWorkNextParams(pid, defer);
  }
  return compactWorkNextParams(pid, { expand: ['orphan_backlog_top3'], ...defer });
}

/**
 * OperatorPollProfile (intake tail) — Phase 0 WG handoff after bus poll.
 * Pair with `wgLoopBatch` in mcpWgPresets.mjs (same work_next params via intakeWorkNextParams).
 * Intake does **not** batch `discovery.search` — use `agents.work_next` / `discovery.summary`
 * and docs_nav for routing (go-085520 read cap = 1 search per batch on IDE reads).
 */
export function platformIntakeTailBatch(pid = 1, overrides = {}) {
  const steps = [wgOperatorHandoffPlanStep(pid)];
  if (!intakeSkipBacklogSummary()) {
    steps.push({
      id: 'reports',
      action: 'diagnostics.reports.backlog_summary',
      params: intakeBacklogSummaryParams(pid),
    });
  }
  if (intakeIngestDryRunProbeEnabled() && !intakeSkipBacklogSummary()) {
    steps.push({
      id: 'ingest_probe',
      action: 'diagnostics.reports.ingest_orphans',
      params: ingestOrphansParams(pid),
      dependsOn: ['reports'],
    });
  }
  if (intakeWantsConsistencyScan()) {
    steps.push({
      id: 'consistency',
      action: 'diagnostics.consistency.scan',
      params: {
        project_id: pid,
        scan_profile: 'lite',
        sync_plan: false,
        include_facets: true,
      },
    });
  }
  if (!intakeTailSkipsWorkNext()) {
    steps.push({
      id: 'wg',
      action: 'agents.work_next',
      params: { ...intakeWorkNextParams(pid), ...(overrides.work_next || {}) },
    });
  }
  return {
    context: { project_id: pid },
    options: intakeTailBatchOptions('mcp-op intake tail'),
    steps,
  };
}

/** Tail step ids for wire filtering / collectionOk — mirrors platformIntakeTailBatch(). */
export function intakeTailStepIds() {
  const ids = ['plan'];
  if (!intakeSkipBacklogSummary()) {
    ids.push('reports');
    if (intakeIngestDryRunProbeEnabled()) {
      ids.push('ingest_probe');
    }
  }
  if (intakeWantsConsistencyScan()) {
    ids.push('consistency');
  }
  if (!intakeTailSkipsWorkNext()) {
    ids.push('wg');
  }
  return ids;
}

/** Skip-inbox fast path: whoami + tail in one HTTP (WG batch stamp + one RTT). */
export function platformIntakeWhoamiTailBatch(pid = 1) {
  return {
    context: { project_id: pid },
    options: intakeTailBatchOptions('mcp-op intake whoami+tail'),
    steps: [
      { id: 'whoami', action: 'bots.bus.whoami', params: { project_id: pid } },
      ...platformIntakeTailBatch(pid).steps,
    ],
  };
}

/** Default inbox path: whoami + inbox + tail in one HTTP (prefetch + batch backlog stamp). */
export function platformIntakeWhoamiInboxTailBatch(pid = 1) {
  return {
    context: { project_id: pid },
    options: intakeTailBatchOptions('mcp-op intake whoami+inbox+tail'),
    steps: [
      { id: 'whoami', action: 'bots.bus.whoami', params: { project_id: pid } },
      {
        id: 'inbox',
        action: 'bots.bus.inbox_operator_intake',
        params: { project_id: pid, ...INBOX_PARAMS },
      },
      ...platformIntakeTailBatch(pid).steps,
    ],
  };
}

/** Deprecated when prod has `bots.bus.inbox_operator_intake` — single-flight intake uses `platformIntakePhasedBatch` only. */
function legacyInboxFallbackSteps(pid) {
  return OPERATOR_HANDLES.map((handle) => ({
    id: `inbox-${handle}`,
    action: 'bots.bus.inbox',
    params: {
      project_id: pid,
      handle,
      reply_for: handle,
      reply_for_scope: 'pending',
      include_messages: true,
      ...INBOX_PARAMS,
    },
  }));
}

/** Inbox-only fallback when inbox_operator_intake missing (phased intake). */
export function platformInboxFallbackBatch(pid = 1) {
  return {
    context: { project_id: pid },
    options: intakeOptions('mcp-op intake inbox fallback'),
    steps: legacyInboxFallbackSteps(pid),
  };
}

/** Fallback when inbox_operator_intake missing on prod image (legacy monolithic intake). */
export function platformIntakeFallbackBatch(pid = 1) {
  return {
    context: { project_id: pid },
    options: intakeOptions('mcp-op intake fallback'),
    steps: [
      ...legacyInboxFallbackSteps(pid),
      ...platformIntakeTailBatch(pid).steps,
    ],
  };
}

/**
 * Parse `action key=value` tokens into one batch step.
 * @param {string[]} tokens — e.g. ['agents.work_next', 'detail=compact', 'limit=5']
 */
export function stepFromCliTokens(tokens) {
  if (!tokens?.length) return null;
  const action = tokens[0];
  if (!action?.includes('.')) return null;
  const params = {};
  for (let i = 1; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (!t || t.startsWith('--')) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) continue;
    const key = t.slice(0, eq).trim();
    const raw = t.slice(eq + 1);
    params[key] = coerceScalar(raw);
  }
  if (action === 'agents.work_next') {
    const pid = Number(params.project_id || 1) || 1;
    Object.assign(params, workNextParamsFromOperatorTail(pid, params));
  }
  return { id: action.replace(/\./g, '_'), action, params };
}

function coerceScalar(raw) {
  const v = String(raw ?? '').trim();
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  if (/^-?\d+$/.test(v)) {
    const n = Number(v);
    if (Number.isSafeInteger(n)) return n;
  }
  if (
    (v.startsWith('{') && v.endsWith('}')) ||
    (v.startsWith('[') && v.endsWith(']'))
  ) {
    try {
      return JSON.parse(v);
    } catch {
      /* fall through */
    }
  }
  return v;
}