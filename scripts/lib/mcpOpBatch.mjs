/**
 * Single-action batches + stdout envelope for mcp-op (DRY execute path).
 */

import { compactExecuteSummary } from './mcpCompactSummary.mjs';
import { executeBatch, executeReadBatch } from './mcpOperatorSession.mjs';
import { executeStepsSequential } from './mcpExecuteSequential.mjs';
import { batchTimeoutMs, timeoutMsForAction } from './mcpOpTimeout.mjs';
import { coalesceDuplicatePlanGetInBatch } from './mcpBatchPlanGetCoalesce.mjs';
import { dedupeBatchStepsInBatch } from './mcpBatchStepDedupe.mjs';
import { ensureDirectExecutionIntent } from '../../plugins/agentstack/lib/plugin-kernel/batchSemanticAnchor.mjs';
import { operatorBatchOptions } from './mcpOpPresets.mjs';

/** Coalesce + semantic anchor. `executeBatch` applies the same prep — do not call both before POST. */
export function prepareOperatorExecuteBatch(batch, { projectId } = {}) {
  if (projectId && Number.isFinite(projectId) && batch && !batch.context) {
    batch.context = { project_id: projectId };
  }
  const { batch: planCoalesced, dropped: planGetDropped } =
    coalesceDuplicatePlanGetInBatch(batch);
  const { batch: deduped, dropped: stepsDropped } =
    dedupeBatchStepsInBatch(planCoalesced);
  return {
    batch: ensureDirectExecutionIntent(deduped),
    planGetDropped,
    stepsDropped,
  };
}

export function singleActionBatch(action, params, projectId, goal) {
  const pid = Number(projectId);
  return {
    context: { project_id: pid },
    options: operatorBatchOptions(goal),
    steps: [
      {
        id: 's1',
        action,
        params: { ...params, project_id: pid },
      },
    ],
  };
}

export async function runSingleBatch(batch, { full = false, timeoutMs: timeoutOverride } = {}) {
  const timeoutMs =
    Number.isFinite(timeoutOverride) && timeoutOverride > 0
      ? timeoutOverride
      : batchTimeoutMs(batch);
  const raw = await executeBatch(batch, { timeoutMs });
  const compact = compactExecuteSummary(raw, { full });
  return { raw, compact };
}

export async function runSequentialBatch(batch, { full = false, onStep, timeoutMsForStep } = {}) {
  const raw = await executeStepsSequential(batch, { onStep, timeoutMsForStep });
  const compact = compactExecuteSummary(raw, { full });
  return { raw, compact };
}

export async function runReadBatch(batch, { full = false } = {}) {
  const raw = await executeReadBatch(batch);
  const compact = compactExecuteSummary(raw, { full });
  return { raw, compact };
}

export function emitOpResult(compact, extra) {
  console.log(JSON.stringify(extra ? { ...compact, ...extra } : compact, null, 2));
  if (compact?.ok === false) process.exitCode = 1;
}