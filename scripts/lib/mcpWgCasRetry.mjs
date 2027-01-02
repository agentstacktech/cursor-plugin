/**
 * One-shot CAS retry for operator plan_patch batches (W9 / QA pid 921015).
 */

import { extractFailedStepMeta } from './mcpOpUiOutcome.mjs';
import { planPatchConflictCurrentRevision } from './mcpOpStepData.mjs';
import {
  isEcosystemSliceBusyEnvelope,
  isPostgresTransientEnvelope,
  maybeRetryEcosystemSliceBusy,
} from './mcpExecuteStepRetry.mjs';
import { normalizeSingleExecuteEnvelope } from './mcpNormalizeWire.mjs';
import { planClaimTerminalNoSliceRetry } from './mcpClaimPersistGate.mjs';

/** @param {unknown} raw */
/** @param {unknown} compactOrRaw */
export function extractPlanPatchRevisionAfter(compactOrRaw) {
  const root = compactOrRaw && typeof compactOrRaw === 'object' ? compactOrRaw : {};
  const steps = Array.isArray(root.steps) ? root.steps : [];
  const patchStep =
    steps.find((s) => s && (s.id === 'patch' || s.action === 'agents.plan_patch')) ||
    steps[0] ||
    root;
  const summary = patchStep?.summary && typeof patchStep.summary === 'object' ? patchStep.summary : {};
  const data =
    patchStep?.result?.data && typeof patchStep.result.data === 'object'
      ? patchStep.result.data
      : patchStep?.data && typeof patchStep.data === 'object'
        ? patchStep.data
        : {};
  const raw =
    summary.revision_after ??
    data.revision_after ??
    summary.new_revision ??
    data.new_revision ??
    summary.revision ??
    data.revision;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function executeRawFailedWithPlanRevisionConflict(raw) {
  const meta = extractFailedStepMeta(raw);
  const code = String(meta?.error_code || meta?.failed_step_error_code || '').trim();
  if (code === 'plan_revision_conflict') return true;
  const msg = JSON.stringify(raw || '').toLowerCase();
  return msg.includes('plan_revision_conflict');
}

/**
 * Run a single plan_patch batch; on plan_revision_conflict rebuild once (fresh revision prefetch).
 * @param {() => Promise<object>} buildBatch
 * @param {(batch: object, opts: { full?: boolean }) => Promise<{ compact: object, raw: unknown }>} runSingleBatch
 * @param {{ full?: boolean, phaseLog?: (msg: string) => void, label?: string }} opts
 */
function batchFailedWithSliceOrPg(compact, raw) {
  const norm = normalizeSingleExecuteEnvelope(
    raw && typeof raw === 'object' ? raw : compact && typeof compact === 'object' ? compact : {},
  );
  return isEcosystemSliceBusyEnvelope(norm) || isPostgresTransientEnvelope(norm);
}

export async function runPlanPatchBatchWithCasRetry(buildBatch, runSingleBatch, opts = {}) {
  const {
    full,
    phaseLog = () => {},
    label = 'plan_patch',
    maxAttempts = 3,
    retryDelayMs = 1200,
    retryBackoff = 1.5,
    sliceBusyMaxAttempts = 10,
  } = opts;
  let forcedIfMatchRevision;
  let result = await runSingleBatch(
    await buildBatch(forcedIfMatchRevision ? { forcedIfMatchRevision } : {}),
    { full },
  );
  let attempt = 1;
  let delayMs = retryDelayMs;
  while (
    attempt < maxAttempts &&
    result.compact?.ok === false &&
    executeRawFailedWithPlanRevisionConflict(result.raw)
  ) {
    const liveRev = planPatchConflictCurrentRevision(result.raw);
    if (liveRev) {
      forcedIfMatchRevision = liveRev;
      phaseLog(
        `${label}: plan_revision_conflict — retry ${attempt}/${maxAttempts - 1} with current_revision=${liveRev}`,
      );
    } else {
      forcedIfMatchRevision = undefined;
      phaseLog(
        `${label}: plan_revision_conflict — retry ${attempt}/${maxAttempts - 1} after ${delayMs}ms`,
      );
      await new Promise((r) => setTimeout(r, delayMs));
    }
    attempt += 1;
    delayMs = Math.min(15000, Math.round(delayMs * retryBackoff));
    result = await runSingleBatch(
      await buildBatch(forcedIfMatchRevision ? { forcedIfMatchRevision } : {}),
      { full },
    );
  }
  if (
    result.compact?.ok === false &&
    !planClaimTerminalNoSliceRetry(result.raw, result.compact) &&
    batchFailedWithSliceOrPg(result.compact, result.raw)
  ) {
    const batch = await buildBatch();
    const retried = await maybeRetryEcosystemSliceBusy(
      normalizeSingleExecuteEnvelope(result.raw ?? result.compact ?? {}),
      batch,
      async (b) => {
        const next = await runSingleBatch(b, { full });
        return normalizeSingleExecuteEnvelope(next.raw ?? next.compact ?? {});
      },
      { maxAttempts: sliceBusyMaxAttempts },
    );
    if (!isEcosystemSliceBusyEnvelope(retried) && !isPostgresTransientEnvelope(retried)) {
      result = { compact: retried, raw: retried };
    }
  }
  return result;
}