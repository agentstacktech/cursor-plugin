/**
 * Phased Phase 0 intake — never one monolithic execute batch (inbox / WG can stall).
 * Gene: repo.plugins.operator_mcp_cli.gen1
 */

import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { batchCompleted } from './mcpIntakeContract.mjs';
import { compactExecuteSummary } from './mcpCompactSummary.mjs';
import { executeBatch } from './mcpOperatorSession.mjs';
import { executeStepsSequential } from './mcpExecuteSequential.mjs';
import {
  platformInboxFallbackBatch,
  platformIntakeInboxBatch,
  platformIntakeTailBatch,
  platformIntakeWhoamiBatch,
} from './mcpOpPresets.mjs';
import { buildIntakeArtifactFields } from './mcpIntakeArtifact.mjs';
import { emitOpProgress } from './mcpOpProgress.mjs';

const INTAKE_LOCK = join(tmpdir(), 'agentstack-mcp-intake.lock');

let _mirrorPhaseToStdout = false;

/** @deprecated use file+TTY progress via emitOpProgress; kept for API compat */
export function setIntakeStdoutMirror(enabled) {
  _mirrorPhaseToStdout = Boolean(enabled);
}

export function phaseLog(label) {
  emitOpProgress(`[mcp-op:phase] ${label}`, { mirror: _mirrorPhaseToStdout });
}

export function responseSteps(response) {
  if (Array.isArray(response?.steps)) return response.steps;
  if (Array.isArray(response?.data?.steps)) return response.data.steps;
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

/** Wall-clock cap for the whole phased intake (avoids ~4×HTTP retry × multi-phase hang). */
export function intakeTotalTimeoutMs() {
  return Math.max(
    120_000,
    Number(process.env.AGENTSTACK_MCP_INTAKE_TOTAL_TIMEOUT_MS || 180_000),
  );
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
  plan: 30_000,
  reports: 45_000,
  wg: 120_000,
};

export function intakeTailStepTimeoutMs(stepId) {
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
  return base;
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
    const msg = String(err?.message || err);
    const timedOut = /aborted|timeout/i.test(msg);
    inbox = timedOut
      ? clientTimeoutEnvelope(
          'mcp-op intake inbox',
          'inbox',
          'bots.bus.inbox_operator_intake',
        )
      : {
          ok: false,
          success: false,
          partial_success: true,
          steps: [
            {
              id: 'inbox',
              action: 'bots.bus.inbox_operator_intake',
              status: 'error',
              error_code: 'client_error',
              error_message: msg,
            },
          ],
        };
  }
  let fallback;
  if (inboxActionNotFound(inbox)) {
    phaseLog('intake: inbox_operator_intake missing — fallback handles …');
    try {
      fallback = await executeBatch(platformInboxFallbackBatch(pid), {
        timeoutMs: intakeInboxTimeoutMs(),
        maxAttempts: intakeMaxHttpAttempts(),
        ...httpOpts,
      });
    } catch (err) {
      const msg = String(err?.message || err);
      const timedOut = /aborted|timeout/i.test(msg);
      fallback = timedOut
        ? clientTimeoutEnvelope('mcp-op intake inbox fallback', 'inbox-cursor-ops', 'bots.bus.inbox')
        : {
            ok: false,
            success: false,
            partial_success: true,
            steps: [
              {
                id: 'inbox-fallback',
                status: 'error',
                error_code: 'client_error',
                error_message: msg,
              },
            ],
          };
    }
  }
  return { inbox, fallback, skipInbox: false };
}

/** One HTTP call per tail step so a slow work_next does not block plan/reports. */
export async function runTailPhase(pid, httpOpts = {}) {
  const tailBatch = platformIntakeTailBatch(pid);
  return executeStepsSequential(tailBatch, {
    onStep: (step) => {
      const timeoutMs = intakeTailStepTimeoutMs(step.id);
      phaseLog(`intake: ${step.id} (timeout ${timeoutMs}ms) …`);
    },
    timeoutMsForStep: (step) => intakeTailStepTimeoutMs(step.id),
    executeOpts: { maxAttempts: intakeMaxHttpAttempts(), ...httpOpts },
  });
}

export function intakeCollectionOk(merged, { fallback, skipInbox }) {
  if (fallback) {
    const steps = responseSteps(fallback);
    return steps.length > 0 && steps.every((step) => step?.status === 'success');
  }
  if (skipInbox) {
    const steps = responseSteps(merged);
    return ['plan', 'reports', 'wg'].every(
      (id) => steps.find((s) => s?.id === id)?.status === 'success',
    );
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
  phaseLog('intake: acquiring lock …');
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
  phaseLog('intake: whoami …');
    let whoami;
    const t0 = Date.now();
    try {
      whoami = await executeBatch(platformIntakeWhoamiBatch(pid), {
        timeoutMs: 25_000,
        maxAttempts: intakeMaxHttpAttempts(),
        ...httpOpts,
      });
    } catch (err) {
      const msg = String(err?.message || err);
      whoami = /aborted|timeout/i.test(msg)
        ? clientTimeoutEnvelope('mcp-op intake whoami', 'whoami', 'bots.bus.whoami')
        : {
            ok: false,
            success: false,
            partial_success: true,
            steps: [
              {
                id: 'whoami',
                action: 'bots.bus.whoami',
                status: 'error',
                error_code: 'client_error',
                error_message: msg,
              },
            ],
          };
    }
    timings.whoami_ms = Date.now() - t0;
    const tInbox = Date.now();
    const { inbox, fallback, skipInbox: inboxSkipped } = await runInboxPhase(pid, httpOpts);
    timings.inbox_ms = Date.now() - tInbox;
    const tTail = Date.now();
    const tail = await runTailPhase(pid, httpOpts);
    timings.tail_ms = Date.now() - tTail;
    const raw = mergeExecuteViews([whoami, inbox, tail].filter(Boolean));
    const mergedForOk = mergeExecuteViews(
      fallback ? [whoami, fallback, tail] : [whoami, inbox, tail].filter(Boolean),
    );
    const collectionOk = intakeCollectionOk(mergedForOk, {
      fallback,
      skipInbox: inboxSkipped,
    });
    if (writeArtifact && out) {
      const viewForArtifact = fallback ? mergeExecuteViews([whoami, fallback, tail]) : raw;
      const artifactExtra = buildIntakeArtifactFields(viewForArtifact, pid);
      const payload = {
        polled_at: new Date().toISOString(),
        project_id: pid,
        ok: collectionOk,
        intake_phased: true,
        intake_tail_phased: true,
        intake_timings_ms: timings,
        intake_elapsed_ms: Date.now() - started,
        intake_skip_inbox: inboxSkipped || undefined,
        intake_fallback: fallback ? { reason: 'action_not_found' } : undefined,
        ...artifactExtra,
        execute: raw,
        whoami_execute: whoami,
        inbox_execute: inbox,
        tail_execute: tail,
        fallback_execute: fallback,
      };
      await mkdir(dirname(out), { recursive: true });
      await writeFile(out, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    }
    const view = fallback ? mergeExecuteViews([whoami, fallback, tail]) : raw;
    const compact = compactExecuteSummary(view, { full });
  return {
    collectionOk,
    compact,
    artifact: writeArtifact ? out : undefined,
    raw: view,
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