/**
 * Phased Phase 0 intake — never one monolithic execute batch (inbox / WG can stall).
 * Gene: repo.plugins.operator_mcp_cli.gen1
 */

import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  batchCompleted,
  intakeInboxComplete,
} from './mcpIntakeContract.mjs';
import { batchHonestPartial, compactExecuteSummary } from './mcpCompactSummary.mjs';
import { executeBatch } from './mcpOperatorSession.mjs';
import { executeStepsSequential } from './mcpExecuteSequential.mjs';
import {
  maybeRetryRegistryWarmingStep,
  isRegistryWarmingStep,
  registryWarmingDelayMs,
} from './mcpExecuteStepRetry.mjs';
import { sleep } from '../../plugins/agentstack/lib/plugin-kernel/mcpTransportPolicy.mjs';
import {
  platformInboxFallbackBatch,
  platformIntakeInboxBatch,
  intakeBacklogSummaryParams,
  ingestOrphansParams,
  intakeIngestDryRunProbeEnabled,
  intakeTailStepIds,
  platformIntakeTailBatch,
  platformIntakeWhoamiBatch,
  platformIntakeWhoamiInboxBatch,
  platformIntakeWhoamiInboxTailBatch,
  platformIntakeWhoamiTailBatch,
  intakeTailSkipsBacklogSummary,
  operatorBatchOptions,
} from './mcpOpPresets.mjs';
import { heavyOperatorTimeoutMs } from './mcpOpTimeout.mjs';

function intakeWgUsesHeavyBudget() {
  const v = String(process.env.AGENTSTACK_MCP_INTAKE_WG_HEAVY || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

function intakeBacklogRepairEnabled() {
  const v = String(process.env.AGENTSTACK_MCP_INTAKE_BACKLOG_REPAIR || '1')
    .trim()
    .toLowerCase();
  return v !== '0' && v !== 'false' && v !== 'no';
}
import {
  revisionOnlyPlanGetParams,
  compactWorkNextParams,
} from './mcpWgPresets.mjs';
import {
  firstFailedStepIndex,
  stepsFromFailedEnvelope,
} from './mcpBatchResume.mjs';
import {
  buildIntakeArtifactFields,
  intakeBacklogMetricsMissing,
  injectIntakeBacklogRepair,
  readRecentArtifactBacklogMetrics,
  repairViewFromArtifactMetrics,
} from './mcpIntakeArtifact.mjs';
import { emitOpProgress } from './mcpOpProgress.mjs';

const INTAKE_LOCK = join(tmpdir(), 'agentstack-mcp-intake.lock');

/** R0-03: never run overlapping Phase 0 intakes (parallel intake effective = 1). */
const INTAKE_MAX_PARALLEL_FLIGHTS = 1;

let _mirrorPhaseToStdout = false;

/** @deprecated use file+TTY progress via emitOpProgress; kept for API compat */
export function setIntakeStdoutMirror(enabled) {
  _mirrorPhaseToStdout = Boolean(enabled);
}

export function phaseLog(label) {
  emitOpProgress(`[mcp-op:phase] ${label}`, { mirror: _mirrorPhaseToStdout });
}

const INTAKE_STEP_ID_BY_ACTION = {
  'bots.bus.whoami': 'whoami',
  'bots.bus.inbox_operator_intake': 'inbox',
  'agents.plan_get': 'plan',
  'diagnostics.reports.backlog_summary': 'reports',
  'agents.work_next': 'wg',
};

function pendingActionsFromCompletionReceipt(response) {
  const pending = response?.completion?.pending;
  if (!Array.isArray(pending) || !pending.length) return [];
  return pending
    .map((ref) => {
      if (typeof ref === 'string') return ref.trim();
      if (ref && typeof ref === 'object') {
        return String(ref.action || ref.tool || ref.id || '').trim();
      }
      return '';
    })
    .filter(Boolean);
}

/** Wire envelope v2 collapses single-step batches — synthesize intake step rows. */
export function synthesizeStepsFromWireEnvelope(response) {
  if (!response || typeof response !== 'object') return null;
  if (Array.isArray(response.steps) && response.steps.length > 0) return null;
  if (Array.isArray(response.data?.steps) && response.data.steps.length > 0) {
    return null;
  }
  const completed = response.completion?.completed;
  if (!Array.isArray(completed) || completed.length === 0) {
    const stampedAction = String(response._operator_step_action || '').trim();
    if (!stampedAction) return null;
    const statusFailed =
      response.ok === false ||
      response.success === false ||
      String(response.status || '').toLowerCase() === 'error';
    return [
      {
        id: response._operator_step_id || stampedAction,
        action: stampedAction,
        status: statusFailed ? 'error' : 'success',
        result:
          response.data !== undefined && response.data !== null
            ? { data: response.data }
            : undefined,
        error_code: response.failed_step_error_code || response.error_code,
        error_message:
          response.error_message || response.error || response.message,
      },
    ];
  }
  const pendingActions = pendingActionsFromCompletionReceipt(response);

  if (completed.length > 1 || pendingActions.length > 0) {
    const failedIds = new Set(
      (Array.isArray(response.failed_step_ids) ? response.failed_step_ids : []).map(
        (x) => String(x),
      ),
    );
    const failCode = response.failed_step_error_code || response.error_code;
    const failMsg =
      response.error_message || response.error || response.message;
    const failedIdx = Number(
      response.failed_step_index ?? response.data?.failed_step_index,
    );
    const steps = completed.map((raw, i) => {
      const action = String(raw || '').trim();
      const stepId =
        INTAKE_STEP_ID_BY_ACTION[action] || action;
      const failed =
        failedIds.has(stepId) ||
        failedIds.has(action) ||
        (Number.isFinite(failedIdx) && i >= failedIdx);
      return {
        id: stepId,
        action,
        status: failed ? 'error' : 'success',
        error_code: failed ? failCode : undefined,
        error_message: failed ? failMsg : undefined,
      };
    });
    for (const action of pendingActions) {
      const stepId = INTAKE_STEP_ID_BY_ACTION[action] || action;
      steps.push({
        id: stepId,
        action,
        status: 'error',
        error_code: failCode || 'batch_step_pending',
        error_message: failMsg,
      });
    }
    const lastOk = [...steps].reverse().find((s) => s.status === 'success');
    if (
      lastOk &&
      response.data !== undefined &&
      response.data !== null &&
      typeof response.data === 'object' &&
      !Array.isArray(response.data.steps)
    ) {
      lastOk.result = { data: response.data };
    }
    return steps;
  }

  const action = String(completed[0] || '').trim();
  if (!action) return null;
  const stepId =
    response._operator_step_id || INTAKE_STEP_ID_BY_ACTION[action] || action;
  const failedIds = response.failed_step_ids;
  const hasFailedIds = Array.isArray(failedIds) && failedIds.length > 0;
  const statusFailed =
    response.ok === false ||
    response.success === false ||
    hasFailedIds ||
    String(response.status || '').toLowerCase() === 'error';
  return [
    {
      id: stepId,
      action,
      status: statusFailed ? 'error' : 'success',
      result:
        response.data !== undefined && response.data !== null
          ? { data: response.data }
          : undefined,
      error_code: response.failed_step_error_code || response.error_code,
      error_message:
        response.error_message || response.error || response.message,
    },
  ];
}

export function responseSteps(response) {
  if (Array.isArray(response?.steps)) return response.steps;
  if (Array.isArray(response?.data?.steps)) return response.data.steps;
  const synthesized = synthesizeStepsFromWireEnvelope(response);
  if (synthesized) return synthesized;
  return [];
}

export function inboxActionNotFound(response) {
  const inboxStep = responseSteps(response).find(
    (s) => s?.action === 'bots.bus.inbox_operator_intake',
  );
  if (!inboxStep) return false;
  const code = inboxStep.error_code || response?.failed_step_error_code;
  return code === 'action_not_found';
}

export function intakeInboxTimeoutMs() {
  return Math.max(
    20_000,
    Number(process.env.AGENTSTACK_MCP_INTAKE_INBOX_TIMEOUT_MS || 90_000),
  );
}

/** Sequential step budget (single attempt per phase, default caps). */
/** Block tail plan/reports/wg while MCP tool registry is still loading. */
export function intakeBlockedOnRegistry(view) {
  const steps = responseSteps(view);
  const step = steps[0];
  if (!step) return false;
  if (isRegistryWarmingStep(step, view)) return true;
  const msg = String(step.error_message || view?.error_message || '').toLowerCase();
  return msg.includes('registry is still loading');
}

/** @param {() => Promise<object>} runBatch */
export async function executeIntakeWhoamiWithRegistryRetry(
  runBatch,
  httpOpts = {},
  { timeoutMs } = {},
) {
  const batchOpts = {
    timeoutMs: timeoutMs ?? intakeStepTimeoutMs('whoami'),
    maxAttempts: intakeMaxHttpAttempts(),
    ...httpOpts,
  };
  let part = await executeBatch(runBatch(), batchOpts);
  const maxWarm = Math.max(
    1,
    Math.min(5, Number(process.env.AGENTSTACK_MCP_INTAKE_REGISTRY_WARM_RETRIES || 3)),
  );
  for (let i = 0; i < maxWarm && intakeBlockedOnRegistry(part); i += 1) {
    part = await maybeRetryRegistryWarmingStep(part, () => executeBatch(runBatch(), batchOpts));
  }
  return part;
}

export function intakeSequentialBudgetMs() {
  const whoami = intakeStepTimeoutMs('whoami');
  const inboxT = skipInbox() ? 0 : intakeInboxTimeoutMs();
  const head =
    skipInbox() || inboxT === 0
      ? whoami
      : intakeSplitWhoamiInbox()
        ? whoami + inboxT
        : Math.max(whoami, inboxT);
  const tail = intakeTailStepIds().reduce(
    (sum, id) => sum + intakeStepTimeoutMs(id),
    0,
  );
  return head + tail;
}

/** Wall-clock cap for the whole phased intake (avoids ~4×HTTP retry × multi-phase hang). */
export function intakeTotalTimeoutMs() {
  const env = Number(process.env.AGENTSTACK_MCP_INTAKE_TOTAL_TIMEOUT_MS || '');
  if (Number.isFinite(env) && env > 0) {
    return Math.max(120_000, env);
  }
  const slack = 20_000 + intakeMaxHttpAttempts() * 12_000;
  return Math.max(180_000, intakeSequentialBudgetMs() + slack);
}

export function intakeMaxHttpAttempts() {
  const n = Number(process.env.AGENTSTACK_MCP_INTAKE_HTTP_MAX_ATTEMPTS || 2);
  return Math.max(1, Math.min(4, Number.isFinite(n) && n > 0 ? n : 2));
}

function intakeDeadlinePromise(ms, onFire) {
  return new Promise((_, reject) => {
    const timer = setTimeout(() => {
      try {
        onFire?.();
      } catch {
        /* ignore */
      }
      const e = new Error('mcp_intake_total_deadline_exceeded');
      e.code = 'EINTAKEDEADLINE';
      reject(e);
    }, ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

export function intakeDeadlineFailure(started) {
  const elapsed = Date.now() - started;
  return {
    collectionOk: false,
    compact: {
      ok: false,
      partial_success: true,
      failed_step_error_code: 'client_timeout',
      error_message: `intake total deadline exceeded (${elapsed}ms) — raise AGENTSTACK_MCP_INTAKE_TOTAL_TIMEOUT_MS or use --skip-inbox`,
    },
    artifact: undefined,
    raw: {
      ok: false,
      partial_success: true,
      steps: [
        {
          id: 'intake-deadline',
          status: 'error',
          error_code: 'client_timeout',
          error_message: 'mcp_intake_total_deadline_exceeded',
        },
      ],
    },
    timings_ms: { total: elapsed, deadline_exceeded: true },
  };
}

const TAIL_STEP_TIMEOUT_DEFAULTS = {
  whoami: 30_000,
  plan: 45_000,
  reports: 45_000,
  ingest_probe: 90_000,
  wg: 60_000,
};

export function intakeStepTimeoutMs(stepId) {
  const envKey = `AGENTSTACK_MCP_INTAKE_${String(stepId).toUpperCase()}_TIMEOUT_MS`;
  const fromEnv = Number(process.env[envKey] || '');
  if (Number.isFinite(fromEnv) && fromEnv > 0) {
    return Math.max(10_000, fromEnv);
  }
  const fallback = Number(process.env.AGENTSTACK_MCP_INTAKE_TAIL_TIMEOUT_MS || '');
  const base = TAIL_STEP_TIMEOUT_DEFAULTS[stepId] ?? 60_000;
  if (Number.isFinite(fallback) && fallback > 0) {
    return Math.max(10_000, fallback);
  }
  let ms = base;
  if (String(stepId) === 'wg' && intakeWgUsesHeavyBudget()) {
    ms = Math.max(ms, heavyOperatorTimeoutMs());
  }
  return ms;
}

/** Single HTTP tail handoff (plan + reports + compact work_next). */
export function intakeTailHandoffTimeoutMs() {
  const env = Number(process.env.AGENTSTACK_MCP_INTAKE_TAIL_HANDOFF_TIMEOUT_MS || '');
  if (Number.isFinite(env) && env > 0) {
    return Math.max(30_000, env);
  }
  return Math.max(...intakeTailStepIds().map((id) => intakeStepTimeoutMs(id)));
}

function isIntakeTailWireStep(step) {
  return intakeTailStepIds().includes(String(step?.id || ''));
}

/** @deprecated use intakeStepTimeoutMs */
export function intakeTailStepTimeoutMs(stepId) {
  return intakeStepTimeoutMs(stepId);
}

export function skipInbox() {
  const v = String(process.env.AGENTSTACK_MCP_INTAKE_SKIP_INBOX || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

export function mergeExecuteViews(parts) {
  const steps = [];
  let ok = true;
  for (const part of parts) {
    if (!part) continue;
    steps.push(...responseSteps(part));
    if (part.ok === false || part.success === false) ok = false;
  }
  const merged = { ok, success: ok, steps };
  if (!ok) merged.partial_success = true;
  return merged;
}

export function clientTimeoutEnvelope(goal, stepId, action) {
  return {
    ok: false,
    success: false,
    partial_success: true,
    failed_step: stepId,
    failed_step_action: action,
    failed_step_error_code: 'client_timeout',
    steps: [
      {
        id: stepId,
        action,
        status: 'error',
        error_code: 'client_timeout',
        error_message:
          'HTTP fetch aborted — retry step alone or raise AGENTSTACK_MCP_INTAKE_*_TIMEOUT_MS',
      },
    ],
    options: { goal },
  };
}

/** Classify transport failures — do not label pool shed as client_timeout. */
export function intakeStepErrorEnvelope(goal, stepId, action, err) {
  const msg = String(err?.message || err);
  const timedOut = /aborted|timeout/i.test(msg);
  if (timedOut) {
    return clientTimeoutEnvelope(goal, stepId, action);
  }
  const busy =
    err?.code === 'mcp_server_busy' ||
    /database_pool_saturated|pool_saturated|server_busy/i.test(msg);
  const error_code = busy ? 'mcp_server_busy' : 'client_error';
  return {
    ok: false,
    success: false,
    partial_success: true,
    failed_step: stepId,
    failed_step_action: action,
    failed_step_error_code: error_code,
    steps: [
      {
        id: stepId,
        action,
        status: 'error',
        error_code,
        error_message: msg,
      },
    ],
    options: { goal },
  };
}

async function runInboxPhase(pid, httpOpts = {}) {
  if (skipInbox()) {
    phaseLog('intake: skip inbox (AGENTSTACK_MCP_INTAKE_SKIP_INBOX)');
    return { inbox: null, fallback: undefined, skipInbox: true };
  }
  phaseLog(`intake: inbox (timeout ${intakeInboxTimeoutMs()}ms) …`);
  let inbox;
  try {
    inbox = await executeBatch(platformIntakeInboxBatch(pid), {
      timeoutMs: intakeInboxTimeoutMs(),
      maxAttempts: intakeMaxHttpAttempts(),
      ...httpOpts,
    });
  } catch (err) {
    inbox = intakeStepErrorEnvelope(
      'mcp-op intake inbox',
      'inbox',
      'bots.bus.inbox_operator_intake',
      err,
    );
  }
  let fallback;
  if (
    inboxActionNotFound(inbox) &&
    envFlag('AGENTSTACK_MCP_INTAKE_ENABLE_LEGACY_INBOX_FALLBACK')
  ) {
    phaseLog('intake: inbox_operator_intake missing — fallback handles …');
    try {
      fallback = await executeStepsSequential(platformInboxFallbackBatch(pid), {
        onStep: (step) =>
          phaseLog(`intake: fallback ${step.id || step.action} …`),
        timeoutMsForStep: () => intakeInboxTimeoutMs(),
        executeOpts: { maxAttempts: intakeMaxHttpAttempts(), ...httpOpts },
      });
    } catch (err) {
      fallback = intakeStepErrorEnvelope(
        'mcp-op intake inbox fallback',
        'inbox-fallback',
        'bots.bus.inbox',
        err,
      );
    }
  }
  return { inbox, fallback, skipInbox: false };
}

function envFlag(name) {
  const v = String(process.env[name] || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

/** Prod stale batch closure (Python 3.12 `params` free-var on multi-step intake). */
export function intakeParamsFreeVarBatchError(viewOrErr) {
  const chunks = [];
  if (viewOrErr && typeof viewOrErr === 'object') {
    chunks.push(
      String(viewOrErr.error_message || viewOrErr.message || viewOrErr.error || ''),
    );
  } else if (viewOrErr != null) {
    chunks.push(String(viewOrErr));
  }
  for (const step of responseSteps(
    viewOrErr && typeof viewOrErr === 'object' ? viewOrErr : {},
  )) {
    chunks.push(String(step?.error_message || step?.error_code || ''));
    const result = step?.result;
    if (result && typeof result === 'object') {
      chunks.push(
        String(result.error_message || result.error || result.message || ''),
      );
    }
  }
  return chunks.some((m) => /free variable ['']params['']/.test(m));
}

/** Split whoami and inbox into separate HTTP flights (legacy stall isolation). */
function intakeSplitWhoamiInbox() {
  return envFlag('AGENTSTACK_MCP_INTAKE_SPLIT_WHOAMI_INBOX');
}

async function runIntakeWhoamiInboxPhasesSplit(pid, httpOpts, t0) {
  phaseLog('intake: whoami …');
  let whoami;
  try {
    whoami = await executeIntakeWhoamiWithRegistryRetry(
      () => platformIntakeWhoamiBatch(pid),
      httpOpts,
    );
  } catch (err) {
    whoami = intakeStepErrorEnvelope(
      'mcp-op intake whoami',
      'whoami',
      'bots.bus.whoami',
      err,
    );
  }
  const whoamiMs = Date.now() - t0;
  const tInbox = Date.now();
  const { inbox, fallback, skipInbox: inboxSkipped } = await runInboxPhase(
    pid,
    httpOpts,
  );
  return {
    whoami,
    inbox,
    fallback,
    inboxSkipped,
    whoami_ms: whoamiMs,
    inbox_ms: Date.now() - tInbox,
  };
}

function intakeTailCombinedBatchEnabled() {
  if (envFlag('AGENTSTACK_MCP_INTAKE_TAIL_COMBINED')) {
    phaseLog(
      'intake: AGENTSTACK_MCP_INTAKE_TAIL_COMBINED is deprecated — use default plan→reports→wg',
    );
    return true;
  }
  return false;
}

export function planRevisionFromIntakeResponse(res) {
  const steps = responseSteps(res);
  const planStep = steps.find(
    (s) => s.id === 'plan' || s.action === 'agents.plan_get',
  );
  const data =
    planStep?.result?.data ??
    planStep?.result ??
    (res?.completion?.completed?.[0] === 'agents.plan_get' ? res.data : null);
  if (data && typeof data === 'object') {
    const rev = data.revision ?? data.plan_revision ?? data.graph_revision;
    const n = Number(rev);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return 0;
}

async function executeIntakeTailStep(pid, step, httpOpts = {}) {
  const batch = {
    context: { project_id: pid },
    options: operatorBatchOptions(`mcp-op intake ${step.id}`),
    steps: [step],
  };
  const execOpts = { maxAttempts: intakeMaxHttpAttempts(), ...httpOpts };
  const timeoutMs = intakeStepTimeoutMs(step.id);
  phaseLog(`intake: ${step.id} (timeout ${timeoutMs}ms) …`);
  try {
    const batchOpts = { timeoutMs, ...execOpts };
    let part = await executeBatch(batch, batchOpts);
    part = await maybeRetryRegistryWarmingStep(part, () =>
      executeBatch(batch, batchOpts),
    );
    return part;
  } catch (err) {
    const msg = String(err?.message || err);
    return /aborted|timeout/i.test(msg)
      ? clientTimeoutEnvelope(`mcp-op intake ${step.id}`, step.id, step.action)
      : {
          ok: false,
          success: false,
          partial_success: true,
          steps: [
            {
              id: step.id,
              action: step.action,
              status: 'error',
              error_code: 'client_error',
              error_message: msg,
            },
          ],
        };
  }
}

export function tailNeedsResume(view) {
  if (!view) return false;
  return Boolean(stepsFromFailedEnvelope(view)?.length);
}

export async function resumeIntakeTailFromPartial(tailView, pid, httpOpts = {}) {
  const resumeSteps = stepsFromFailedEnvelope(tailView);
  if (!resumeSteps?.length) return tailView;
  phaseLog(`intake: tail resume (${resumeSteps.length} step(s)) …`);
  const resumed = await executeStepsSequential(
    {
      context: { project_id: pid },
      options: operatorBatchOptions('mcp-op intake tail-resume'),
      steps: resumeSteps,
    },
    {
      executeOpts: { maxAttempts: intakeMaxHttpAttempts(), ...httpOpts },
      timeoutMsForStep: (step) =>
        intakeStepTimeoutMs(step.id || step.action || 'wg'),
    },
  );
  const prior = responseSteps(tailView);
  const failIdx = firstFailedStepIndex(prior);
  if (failIdx == null || failIdx <= 0) {
    return mergeExecuteViews([tailView, resumed]);
  }
  const okPrefix = prior.slice(0, failIdx);
  return mergeExecuteViews([{ ok: true, success: true, steps: okPrefix }, resumed]);
}

function intakeTailLegacySequentialEnabled() {
  return envFlag('AGENTSTACK_MCP_INTAKE_TAIL_LEGACY');
}

function intakeTailPhasedRevisionEnabled() {
  return envFlag('AGENTSTACK_MCP_INTAKE_TAIL_PHASED_HTTP');
}

function intakeTailReportsOnlyEnabled() {
  return envFlag('AGENTSTACK_MCP_INTAKE_TAIL_REPORTS_ONLY');
}

/** Exposed for tests / operator docs (pool shed on plan_get/work_next). */
export function intakeTailReportsOnly() {
  return intakeTailReportsOnlyEnabled();
}

/**
 * Tail: plan + backlog + work_next.
 * Default: single HTTP handoff batch (server WG batch stamp).
 * AGENTSTACK_MCP_INTAKE_TAIL_PHASED_HTTP=1 — plan → reports(plan_revision) → wg(graph_revision) (3× HTTP).
 * AGENTSTACK_MCP_INTAKE_TAIL_LEGACY=1 — sequential batch steps without cross-step revision pass-through.
 * AGENTSTACK_MCP_INTAKE_TAIL_COMBINED=1 — deprecated alias for single HTTP batch.
 */
export async function runTailPhase(pid, httpOpts = {}) {
  if (intakeTailReportsOnlyEnabled()) {
    phaseLog('intake: tail reports-only (backlog_summary — skip plan_get/work_next) …');
    return executeIntakeTailStep(
      pid,
      {
        id: 'reports',
        action: 'diagnostics.reports.backlog_summary',
        params: intakeBacklogSummaryParams(pid),
      },
      httpOpts,
    );
  }
  const { attachOperatorWorkNextAgentId } = await import('./mcpWgRun.mjs');
  const wnParams = {};
  await attachOperatorWorkNextAgentId(pid, wnParams, 'intake');
  const tailBatch = platformIntakeTailBatch(pid, { work_next: wnParams });
  const cachedRev = readRecentArtifactBacklogMetrics(pid);
  if (cachedRev?.graph_revision && cachedRev.intake_plan_skip_ok) {
    tailBatch.steps = tailBatch.steps.filter((s) => s.id !== 'plan');
    phaseLog(
      `intake: skip plan_get — artifact revision ${cachedRev.graph_revision} still fresh`,
    );
  }
  const execOpts = { maxAttempts: intakeMaxHttpAttempts(), ...httpOpts };
  const timeoutMs = intakeTailHandoffTimeoutMs();
  if (intakeTailPhasedRevisionEnabled()) {
    return runTailPhaseSequentialWithRevisionHandoff(pid, httpOpts);
  }
  if (intakeTailLegacySequentialEnabled()) {
    throw new Error(
      'AGENTSTACK_MCP_INTAKE_TAIL_LEGACY is removed — use default mcp-op intake (single HTTP tail) or AGENTSTACK_MCP_INTAKE_TAIL_PHASED_HTTP=1',
    );
    return executeStepsSequential(tailBatch, {
      onStep: (step) => {
        const stepTimeoutMs = intakeTailStepTimeoutMs(step.id);
        phaseLog(`intake: ${step.id} (timeout ${stepTimeoutMs}ms) …`);
      },
      timeoutMsForStep: (step) => intakeTailStepTimeoutMs(step.id),
      executeOpts,
    });
  }
  if (intakeTailCombinedBatchEnabled()) {
    phaseLog(`intake: tail combined batch (deprecated env, timeout ${timeoutMs}ms) …`);
    return executeBatch(tailBatch, { timeoutMs, ...execOpts });
  }
  phaseLog(`intake: tail handoff batch (single HTTP, timeout ${timeoutMs}ms) …`);
  return executeBatch(tailBatch, { timeoutMs, ...execOpts });
}

async function runTailPhaseSequentialWithRevisionHandoff(pid, httpOpts = {}) {
  phaseLog('intake: tail plan → reports(plan_revision) → wg (legacy revision handoff) …');
  const planRes = await executeIntakeTailStep(
    pid,
    {
      id: 'plan',
      action: 'agents.plan_get',
      params: revisionOnlyPlanGetParams(pid),
    },
    httpOpts,
  );
  const planRev = planRevisionFromIntakeResponse(planRes);
  const reportsRes = await executeIntakeTailStep(
    pid,
    {
      id: 'reports',
      action: 'diagnostics.reports.backlog_summary',
      params: intakeBacklogSummaryParams(pid, {
        ...(planRev > 0 ? { plan_revision: planRev } : {}),
      }),
    },
    httpOpts,
  );
  const tailViews = [planRes, reportsRes];
  if (intakeIngestDryRunProbeEnabled()) {
    const ingestRes = await executeIntakeTailStep(
      pid,
      {
        id: 'ingest_probe',
        action: 'diagnostics.reports.ingest_orphans',
        params: ingestOrphansParams(pid),
      },
      httpOpts,
    );
    tailViews.push(ingestRes);
  }
  const wgRes = await executeIntakeTailStep(
    pid,
    {
      id: 'wg',
      action: 'agents.work_next',
      params: await (async () => {
        const { attachOperatorWorkNextAgentId } = await import('./mcpWgRun.mjs');
        const wn = compactWorkNextParams(pid, {
          ...(planRev > 0 ? { graph_revision: planRev, plan_revision: planRev } : {}),
        });
        await attachOperatorWorkNextAgentId(pid, wn, 'intake');
        return wn;
      })(),
    },
    httpOpts,
  );
  tailViews.push(wgRes);
  return mergeExecuteViews(tailViews);
}

export function intakeCollectionOk(merged, { fallback, skipInbox, tailReportsOnly }) {
  if (fallback) {
    const steps = responseSteps(fallback);
    return steps.length > 0 && steps.every((step) => step?.status === 'success');
  }
  const reportsOnly = tailReportsOnly || intakeTailReportsOnlyEnabled();
  if (reportsOnly) {
    const steps = responseSteps(merged);
    const reports = steps.find(
      (s) =>
        s?.id === 'reports' ||
        s?.action === 'diagnostics.reports.backlog_summary',
    );
    return reports?.status === 'success';
  }
  if (skipInbox) {
    const steps = responseSteps(merged);
    return intakeTailStepIds().every(
      (id) => steps.find((s) => s?.id === id)?.status === 'success',
    );
  }
  const steps = responseSteps(merged);
  if (
    batchHonestPartial(merged, steps) &&
    intakeInboxComplete(merged) &&
    !intakeBacklogMetricsMissing(merged)
  ) {
    return true;
  }
  return batchCompleted(merged);
}

function intakeLockMaxAgeMs() {
  return Math.max(
    60_000,
    Number(process.env.AGENTSTACK_MCP_INTAKE_LOCK_MAX_AGE_MS || 120_000),
  );
}

function isProcessAlive(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    if (err?.code === 'ESRCH') return false;
    return true;
  }
}

async function readIntakeLockMeta() {
  try {
    const raw = await readFile(INTAKE_LOCK, 'utf8');
    return JSON.parse(raw.trim());
  } catch {
    return null;
  }
}

/** @returns {Promise<'dead_pid'|'stale_age'|null>} */
export async function removeStaleIntakeLockIfNeeded() {
  try {
    const st = await stat(INTAKE_LOCK);
    const meta = await readIntakeLockMeta();
    const byPid = meta?.pid != null && !isProcessAlive(meta.pid);
    const byAge = Date.now() - st.mtimeMs > intakeLockMaxAgeMs();
    if (byPid || byAge) {
      await unlink(INTAKE_LOCK).catch(() => {});
      return byPid ? 'dead_pid' : 'stale_age';
    }
  } catch {
    /* no lock */
  }
  return null;
}

export async function breakIntakeLockIfStale() {
  return (await removeStaleIntakeLockIfNeeded()) != null;
}

async function acquireIntakeLock({ breakLock = false } = {}) {
  phaseLog(
    `intake: acquiring lock (max_parallel=${INTAKE_MAX_PARALLEL_FLIGHTS}) …`,
  );
  if (breakLock) {
    await unlink(INTAKE_LOCK).catch(() => {});
    phaseLog('intake: break-lock cleared lock file');
  }
  const removed = await removeStaleIntakeLockIfNeeded();
  if (removed) phaseLog(`intake: removed stale lock (${removed})`);

  try {
    await writeFile(
      INTAKE_LOCK,
      `${JSON.stringify({ pid: process.pid, started: Date.now() })}\n`,
      { flag: 'wx' },
    );
    return;
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
    const racedStale = await removeStaleIntakeLockIfNeeded();
    if (racedStale) {
      phaseLog(`intake: cleared lock after EEXIST race (${racedStale})`);
      await writeFile(
        INTAKE_LOCK,
        `${JSON.stringify({ pid: process.pid, started: Date.now() })}\n`,
        { flag: 'wx' },
      );
      return;
    }
  }
  const meta = await readIntakeLockMeta();
  phaseLog(
    `intake: lock busy (holder pid=${meta?.pid ?? 'unknown'}) — retry with --break-lock or AGENTSTACK_MCP_INTAKE_NO_LOCK=1`,
  );
  const e = new Error('mcp_intake_lock_busy');
  e.code = 'EINTAKELOCK';
  throw e;
}

async function withIntakeLock(fn, lockOpts = {}) {
  const bypass = String(process.env.AGENTSTACK_MCP_INTAKE_NO_LOCK || '').trim().toLowerCase();
  if (bypass === '1' || bypass === 'true' || bypass === 'yes') {
    return fn();
  }
  await acquireIntakeLock(lockOpts);
  try {
    return await fn();
  } finally {
    await unlink(INTAKE_LOCK).catch(() => {});
  }
}

/**
 * @param {number} pid
 * @param {{ full?: boolean, writeArtifact?: boolean, out?: string }} opts
 */
async function runPhasedIntakeUnlocked(pid, opts = {}) {
  const {
    full = false,
    writeArtifact = false,
    out,
    breakLock = false,
    abortSignal,
  } = opts;
  const httpOpts = abortSignal ? { signal: abortSignal } : {};
  const started = Date.now();
  const timings = {};
  const t0 = Date.now();
    let whoami;
    let inbox;
    let fallback;
    let inboxSkipped = skipInbox();
    let tailPreloaded = null;
    if (inboxSkipped) {
      timings.inbox_ms = 0;
      const splitWhoamiTail =
        intakeTailPhasedRevisionEnabled() || intakeTailLegacySequentialEnabled();
      if (!splitWhoamiTail) {
        phaseLog('intake: whoami+tail (single HTTP, skip inbox) …');
        const tCombined = Date.now();
        try {
          const combined = await executeIntakeWhoamiWithRegistryRetry(
            () => platformIntakeWhoamiTailBatch(pid),
            httpOpts,
            { timeoutMs: intakeTailHandoffTimeoutMs() },
          );
          const steps = responseSteps(combined);
          const isWhoamiStep = (s) =>
            s?.id === 'whoami' || s?.action === 'bots.bus.whoami';
          whoami = {
            ...combined,
            steps: steps.filter(isWhoamiStep),
          };
          tailPreloaded = {
            ...combined,
            steps: steps.filter(isIntakeTailWireStep),
          };
          timings.whoami_ms = 0;
          timings.tail_ms = Date.now() - tCombined;
        } catch (err) {
          whoami = intakeStepErrorEnvelope(
            'mcp-op intake whoami+tail',
            'whoami',
            'bots.bus.whoami',
            err,
          );
          timings.whoami_ms = Date.now() - t0;
        }
      } else {
        phaseLog('intake: whoami (skip inbox, legacy split tail) …');
        try {
          whoami = await executeIntakeWhoamiWithRegistryRetry(
            () => platformIntakeWhoamiBatch(pid),
            httpOpts,
          );
        } catch (err) {
          whoami = intakeStepErrorEnvelope(
            'mcp-op intake whoami',
            'whoami',
            'bots.bus.whoami',
            err,
          );
        }
        timings.whoami_ms = Date.now() - t0;
      }
    } else if (intakeSplitWhoamiInbox()) {
      phaseLog('intake: whoami …');
      try {
        whoami = await executeIntakeWhoamiWithRegistryRetry(
          () => platformIntakeWhoamiBatch(pid),
          httpOpts,
        );
      } catch (err) {
        whoami = intakeStepErrorEnvelope(
          'mcp-op intake whoami',
          'whoami',
          'bots.bus.whoami',
          err,
        );
      }
      timings.whoami_ms = Date.now() - t0;
      const tInbox = Date.now();
      ({ inbox, fallback, skipInbox: inboxSkipped } = await runInboxPhase(pid, httpOpts));
      timings.inbox_ms = Date.now() - tInbox;
    } else {
      const intakeSingleHttpTail =
        !intakeTailPhasedRevisionEnabled() && !intakeTailLegacySequentialEnabled();
      const isWhoamiStep = (s) =>
        s?.id === 'whoami' || s?.action === 'bots.bus.whoami';
      const isInboxStep = (s) =>
        s?.id === 'inbox' || s?.action === 'bots.bus.inbox_operator_intake';
      if (intakeSingleHttpTail) {
        phaseLog('intake: whoami+inbox+tail (single HTTP) …');
        const tCombined = Date.now();
        let combined;
        let usedSplitFallback = false;
        try {
          combined = await executeIntakeWhoamiWithRegistryRetry(
            () => platformIntakeWhoamiInboxTailBatch(pid),
            httpOpts,
            { timeoutMs: intakeTailHandoffTimeoutMs() },
          );
        } catch (err) {
          if (intakeParamsFreeVarBatchError(err)) {
            phaseLog(
              'intake: combined batch params free-var — fallback split whoami+inbox',
            );
            usedSplitFallback = true;
          } else {
            whoami = intakeStepErrorEnvelope(
              'mcp-op intake whoami+inbox+tail',
              'whoami',
              'bots.bus.whoami',
              err,
            );
            inbox = intakeStepErrorEnvelope(
              'mcp-op intake whoami+inbox+tail',
              'inbox',
              'bots.bus.inbox_operator_intake',
              err,
            );
            timings.whoami_ms = Date.now() - t0;
            timings.inbox_ms = 0;
            combined = null;
          }
        }
        if (
          combined &&
          !usedSplitFallback &&
          intakeParamsFreeVarBatchError(combined)
        ) {
          phaseLog(
            'intake: combined batch returned params free-var — fallback split whoami+inbox',
          );
          usedSplitFallback = true;
        }
        if (usedSplitFallback) {
          const split = await runIntakeWhoamiInboxPhasesSplit(pid, httpOpts, t0);
          whoami = split.whoami;
          inbox = split.inbox;
          fallback = split.fallback;
          inboxSkipped = split.inboxSkipped;
          timings.whoami_ms = split.whoami_ms;
          timings.inbox_ms = split.inbox_ms;
        } else if (combined) {
          const steps = responseSteps(combined);
          whoami = { ...combined, steps: steps.filter(isWhoamiStep) };
          inbox = { ...combined, steps: steps.filter(isInboxStep) };
          if (inboxActionNotFound(inbox)) {
            const fb = await runInboxPhase(pid, httpOpts);
            fallback = fb.fallback;
          }
          tailPreloaded = { ...combined, steps: steps.filter(isIntakeTailWireStep) };
          timings.whoami_ms = 0;
          timings.inbox_ms = 0;
          timings.tail_ms = Date.now() - tCombined;
        }
      } else {
        phaseLog('intake: whoami+inbox (single HTTP) …');
        const whoamiInboxTimeout = Math.max(
          intakeStepTimeoutMs('whoami'),
          intakeInboxTimeoutMs(),
        );
        try {
          const combined = await executeIntakeWhoamiWithRegistryRetry(
            () => platformIntakeWhoamiInboxBatch(pid),
            httpOpts,
            { timeoutMs: whoamiInboxTimeout },
          );
          const steps = responseSteps(combined);
          whoami = {
            ...combined,
            steps: steps.filter(isWhoamiStep),
          };
          inbox = {
            ...combined,
            steps: steps.filter(isInboxStep),
          };
          if (inboxActionNotFound(inbox)) {
            const fb = await runInboxPhase(pid, httpOpts);
            fallback = fb.fallback;
          }
        } catch (err) {
          whoami = intakeStepErrorEnvelope(
            'mcp-op intake whoami+inbox',
            'whoami',
            'bots.bus.whoami',
            err,
          );
          inbox = intakeStepErrorEnvelope(
            'mcp-op intake whoami+inbox',
            'inbox',
            'bots.bus.inbox_operator_intake',
            err,
          );
        }
        timings.whoami_ms = Date.now() - t0;
        timings.inbox_ms = 0;
      }
    }
    const tTail = Date.now();
    let tail;
    if (tailPreloaded) {
      tail = tailPreloaded;
    } else if (intakeBlockedOnRegistry(whoami)) {
      const warmStep = responseSteps(whoami)[0];
      const delayMs = registryWarmingDelayMs(warmStep, whoami);
      phaseLog(`intake: tail delayed ${delayMs}ms — registry warming`);
      await sleep(delayMs);
      tail = await runTailPhase(pid, httpOpts);
      if (intakeBlockedOnRegistry(tail)) {
        tail = {
          ok: false,
          success: false,
          partial_success: true,
          intake_tail_skipped: 'registry_warming',
          steps: responseSteps(tail),
        };
      }
    } else {
      tail = await runTailPhase(pid, httpOpts);
    }
    if (tailNeedsResume(tail)) {
      tail = await resumeIntakeTailFromPartial(tail, pid, httpOpts);
    }
    if (!tailPreloaded) {
      timings.tail_ms = Date.now() - tTail;
    }
    let mergedView = mergeExecuteViews(
      fallback ? [whoami, fallback, tail] : [whoami, inbox, tail].filter(Boolean),
    );
    if (intakeBacklogRepairEnabled() && intakeBacklogMetricsMissing(mergedView)) {
      const planRev = planRevisionFromIntakeResponse(mergedView);
      let repair = null;
      if (intakeTailSkipsBacklogSummary()) {
        const cached = readRecentArtifactBacklogMetrics(pid, planRev);
        if (cached) {
          phaseLog('intake: backlog repair from recent artifact (skip HTTP) …');
          repair = repairViewFromArtifactMetrics(cached);
        }
      }
      if (!repair) {
        phaseLog('intake: backlog metrics missing on wire — repair fetch …');
        repair = await executeIntakeTailStep(
          pid,
          {
            id: 'reports',
            action: 'diagnostics.reports.backlog_summary',
            params: intakeBacklogSummaryParams(pid, {
              force_refresh: false,
              ...(planRev > 0 ? { plan_revision: planRev } : {}),
            }),
          },
          httpOpts,
        );
      }
      mergedView = injectIntakeBacklogRepair(mergedView, repair);
    }
    const raw = mergedView;
    const tailReportsOnly = intakeTailReportsOnlyEnabled();
    const collectionOk = intakeCollectionOk(mergedView, {
      fallback,
      skipInbox: inboxSkipped,
      tailReportsOnly,
    });
    if (writeArtifact && out) {
      const artifactExtra = buildIntakeArtifactFields(mergedView, pid);
      const payload = {
        polled_at: new Date().toISOString(),
        project_id: pid,
        ok: collectionOk,
        intake_phased: true,
        intake_tail_phased: true,
        intake_timings_ms: timings,
        intake_elapsed_ms: Date.now() - started,
        intake_skip_inbox: inboxSkipped || undefined,
        intake_tail_reports_only: tailReportsOnly || undefined,
        intake_fallback: fallback ? { reason: 'action_not_found' } : undefined,
        ...artifactExtra,
        execute: raw,
        whoami_execute: whoami,
        inbox_execute: inbox,
        tail_execute: tail,
        fallback_execute: fallback,
      };
      const dedupeMs = Math.max(
        0,
        Number(process.env.AGENTSTACK_MCP_INTAKE_ARTIFACT_DEDUPE_MS || 30_000),
      );
      const intakeBacklogRepaired = responseSteps(mergedView).some(
        (s) => s?.intake_backlog_repair || s?.result?.data?.intake_backlog_artifact_reuse,
      );
      let skipArtifactWrite = false;
      const openCountNow = artifactExtra?.orphan_backlog?.open_count;
      if (
        dedupeMs > 0 &&
        !intakeBacklogRepaired &&
        openCountNow != null
      ) {
        try {
          const prevRaw = await readFile(out, 'utf8');
          const prev = JSON.parse(prevRaw);
          const prevAt = Date.parse(String(prev.polled_at || ''));
          if (
            Number.isFinite(prevAt) &&
            Date.now() - prevAt < dedupeMs &&
            Boolean(prev.ok) === Boolean(collectionOk) &&
            Number(prev.project_id) === Number(pid) &&
            prev.orphan_backlog?.open_count != null
          ) {
            skipArtifactWrite = true;
            phaseLog(
              `intake: artifact dedupe skip (${Date.now() - prevAt}ms < ${dedupeMs}ms)`,
            );
          }
        } catch {
          /* cold path — write */
        }
      }
      if (!skipArtifactWrite) {
        await mkdir(dirname(out), { recursive: true });
        await writeFile(out, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      }
    }
    const compact = compactExecuteSummary(mergedView, { full });
  return {
    collectionOk,
    compact,
    artifact: writeArtifact ? out : undefined,
    raw: mergedView,
    timings_ms: { ...timings, total: Date.now() - started },
  };
}

export async function runPhasedIntake(pid, opts = {}) {
  const totalMs = intakeTotalTimeoutMs();
  phaseLog(`intake: begin (total deadline ${totalMs}ms)`);
  const started = Date.now();
  const lockOpts = opts.breakLock ? { breakLock: true } : {};
  const abortCtrl = new AbortController();
  try {
    return await Promise.race([
      withIntakeLock(
        () =>
          runPhasedIntakeUnlocked(pid, {
            ...opts,
            abortSignal: abortCtrl.signal,
          }),
        lockOpts,
      ),
      intakeDeadlinePromise(totalMs, () => abortCtrl.abort()),
    ]);
  } catch (err) {
    if (err?.code === 'EINTAKEDEADLINE') {
      phaseLog(`intake: total deadline exceeded after ${Date.now() - started}ms`);
      return intakeDeadlineFailure(started);
    }
    throw err;
  }
}