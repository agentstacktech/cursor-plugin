/**
 * Per-step MCP retries (registry warming) — complements HTTP-level shed retry.
 */

import { sleep } from '../../plugins/agentstack/lib/plugin-kernel/mcpTransportPolicy.mjs';
import { responseSteps } from './mcpIntakePhased.mjs';

export function stepErrorCode(step, envelope) {
  if (!step) return envelope?.failed_step_error_code || '';
  return String(
    step.error_code ||
      step.result?.data?.error_code ||
      step.result?.error_code ||
      envelope?.failed_step_error_code ||
      '',
  ).trim();
}

export function isRegistryWarmingStep(step, envelope) {
  return stepErrorCode(step, envelope) === 'registry_warming';
}

export function registryWarmingDelayMs(step, envelope) {
  const ms = Number(
    step?.retry_after_ms ??
      step?.result?.data?.retry_after_ms ??
      envelope?.retry_after_ms ??
      envelope?.data?.retry_after_ms ??
      2200,
  );
  if (!Number.isFinite(ms) || ms <= 0) return 2200;
  return Math.min(ms, 60_000);
}

/**
 * One registry-warming retry for a single-step execute envelope.
 * @param {object} part — execute response
 * @param {() => Promise<object>} retryFn
 */
export async function maybeRetryRegistryWarmingStep(part, retryFn) {
  const steps = responseSteps(part);
  const step = steps[0];
  if (!isRegistryWarmingStep(step, part)) return part;
  await sleep(registryWarmingDelayMs(step, part));
  return retryFn();
}

const _SLICE_BUSY_ACTIONS = new Set([
  'agents.plan_reclaim_stale',
  'agents.plan_patch',
  'agents.plan_claim',
  'agents.plan_cleanup_apply',
  'agents.plan_heal_leaf',
  'agents.plan_storage_registry_compact',
]);

export function sliceBusyDelayMs(step, envelope) {
  return registryWarmingDelayMs(step, envelope);
}

export function isEcosystemSliceBusyEnvelope(envelope) {
  const top = String(
    envelope?.error_code ||
      envelope?.data?.error_code ||
      envelope?.failed_step_error_code ||
      '',
  ).trim();
  if (top === 'ecosystem_slice_busy') return true;
  const steps = responseSteps(envelope);
  if (steps.length === 1 && stepErrorCode(steps[0], envelope) === 'ecosystem_slice_busy') {
    return true;
  }
  for (const step of steps) {
    if (String(step?.action || '').trim() !== 'agents.plan_claim') continue;
    const data = step?.result?.data;
    if (data && typeof data === 'object') {
      const tl = data.task_list;
      if (
        data.ecosystem_slice_busy ||
        (tl && typeof tl === 'object' && tl.ecosystem_slice_busy)
      ) {
        return true;
      }
    }
  }
  return false;
}

export function isOperatorMutationTimeoutEnvelope(envelope) {
  const top = String(
    envelope?.error_code ||
      envelope?.data?.error_code ||
      envelope?.failed_step_error_code ||
      '',
  ).trim();
  if (top !== 'execution_error') return false;
  const msg = String(
    envelope?.message ||
      envelope?.error?.message ||
      envelope?.data?.reason ||
      '',
  ).toLowerCase();
  return msg.includes('timeouterror') || msg.includes('timeout');
}

export function isPostgresTransientEnvelope(envelope) {
  const top = String(
    envelope?.error_code ||
      envelope?.data?.error_code ||
      envelope?.failed_step_error_code ||
      '',
  ).trim();
  if (top === 'db_unavailable') return true;
  const steps = responseSteps(envelope);
  if (steps.length === 1 && stepErrorCode(steps[0], envelope) === 'db_unavailable') {
    return true;
  }
  return false;
}

/** PG recovery window — retrying plan_claim/reconcile wastes minutes per node. */
export function isPostgresMutationPausedEnvelope(envelope) {
  if (!isPostgresTransientEnvelope(envelope)) return false;
  if (envelope?.retryable === false) return true;
  const data = envelope?.data;
  if (data && typeof data === 'object' && data.retryable === false) return true;
  const blob = [
    envelope?.error,
    envelope?.message,
    data?.error,
    data?.message,
  ]
    .map((x) => String(x || '').toLowerCase())
    .join(' ');
  if (blob.includes('batch mutation paused') || blob.includes('recovery —')) return true;
  const step = responseSteps(envelope)[0];
  const stepData = step?.result?.data;
  if (stepData && typeof stepData === 'object' && stepData.retryable === false) return true;
  return false;
}

/**
 * Retry pid=1 ecosystem slice writes when another operator holds the mutex.
 * @param {object} envelope — normalized execute response
 * @param {object} batch — same batch to replay (idempotent reclaim/patch)
 * @param {(batch: object, opts: object) => Promise<object>} executeFn
 * @param {{ timeoutMs?: number, maxAttempts?: number, actions?: string[] }} opts
 */
const _INGEST_ORPHANS_ACTION = 'diagnostics.reports.ingest_orphans';
const _INGEST_PLAN_CONFLICT_CODES = new Set([
  'plan_archive_conflict',
  'plan_revision_conflict',
]);

export function isIngestOrphansPlanConflictEnvelope(envelope, batch) {
  const steps = responseSteps(envelope);
  const step = steps[0];
  const action = String(
    batch?.steps?.[0]?.action ||
      envelope?._operator_step_action ||
      step?.action ||
      '',
  ).trim();
  if (action !== _INGEST_ORPHANS_ACTION) return false;
  const code = String(
    stepErrorCode(step, envelope) ||
      envelope?.error_code ||
      envelope?.failed_step_error_code ||
      envelope?.data?.error_code ||
      '',
  ).trim();
  if (!_INGEST_PLAN_CONFLICT_CODES.has(code)) return false;
  const data = step?.result?.data ?? envelope?.data;
  if (data && typeof data === 'object' && data.retryable === false) return false;
  return true;
}

/**
 * One replay: plan_get (archived) then ingest_orphans with dependsOn — matches server ingress ladder.
 */
export async function maybeRetryIngestOrphansPlanConflict(envelope, batch, executeFn, opts = {}) {
  if (opts._ingestConflictRetried) return envelope;
  if (!isIngestOrphansPlanConflictEnvelope(envelope, batch)) return envelope;
  const step = batch?.steps?.[0];
  if (!step || typeof step !== 'object') return envelope;
  const params =
    step.params && typeof step.params === 'object' ? { ...step.params } : {};
  const pid = Number(params.project_id ?? batch?.context?.project_id ?? 1);
  if (Number.isFinite(pid) && pid > 0) params.project_id = pid;
  const replay = {
    context: batch?.context,
    options: batch?.options,
    steps: [
      {
        id: 'pg',
        action: 'agents.plan_get',
        params: { project_id: pid, home: 'project', include_archived: true },
      },
      {
        id: 'io',
        action: _INGEST_ORPHANS_ACTION,
        params,
        dependsOn: ['pg'],
      },
    ],
  };
  await sleep(Math.min(Math.max(Number(opts.ingestConflictBackoffMs) || 600, 200), 5000));
  return executeFn(replay, {
    ...opts,
    _ingestConflictRetried: true,
    _skipOperatorSliceRetry: true,
  });
}

export async function maybeRetryEcosystemSliceBusy(envelope, batch, executeFn, opts = {}) {
  const action = String(batch?.steps?.[0]?.action || '').trim();
  const allow = opts.actions ?? _SLICE_BUSY_ACTIONS;
  const allowed = allow instanceof Set ? allow : new Set(allow);
  if (!allowed.has(action)) return envelope;

  const maxAttempts = Math.min(Math.max(Number(opts.maxAttempts) || 12, 1), 24);
  let current = envelope;
  let attempt = 0;
  let step = responseSteps(current)[0];

  const pgBackoffMs = Math.min(Math.max(Number(opts.postgresBackoffMs) || 8000, 2000), 45_000);

  while (attempt < maxAttempts) {
    const sliceBusy = isEcosystemSliceBusyEnvelope(current);
    const pgPaused = isPostgresMutationPausedEnvelope(current);
    const pgTransient =
      !pgPaused &&
      opts.retryPostgresTransient !== false &&
      isPostgresTransientEnvelope(current) &&
      allowed.has(action);
    const opTimeout =
      opts.retryOperatorTimeout !== false &&
      isOperatorMutationTimeoutEnvelope(current) &&
      allowed.has(action);
    if (!sliceBusy && !pgTransient && !opTimeout) break;

    const delay = sliceBusy
      ? sliceBusyDelayMs(step, current)
      : opTimeout
        ? Math.min(pgBackoffMs, 5000)
        : pgBackoffMs;
    await sleep(delay);
    attempt += 1;
    if (process.env.AGENTSTACK_MCP_OP_VERBOSE !== '0') {
      const reason = sliceBusy
        ? 'ecosystem_slice_busy'
        : opTimeout
          ? 'execution_timeout'
          : 'db_unavailable';
      console.error(
        `[mcp-execute] ${reason} (${action}) retry ${attempt}/${maxAttempts} after ${delay}ms`,
      );
    }
    current = await executeFn(batch, { timeoutMs: opts.timeoutMs });
    const stepsNow = responseSteps(current);
    if (stepsNow[0]) step = stepsNow[0];
  }
  return current;
}