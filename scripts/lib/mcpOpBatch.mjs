/**
 * Single-action batches + stdout envelope for mcp-op (DRY execute path).
 */

import { compactExecuteSummary } from './mcpCompactSummary.mjs';
import { executeBatch, executeReadBatch } from './mcpOperatorSession.mjs';
import { executeStepsSequential } from './mcpExecuteSequential.mjs';
import { timeoutMsForAction } from './mcpOpTimeout.mjs';

export function singleActionBatch(action, params, projectId, goal) {
  const pid = Number(projectId);
  return {
    context: { project_id: pid },
    options: { stopOnError: true, goal },
    steps: [
      {
        id: 's1',
        action,
        params: { ...params, project_id: pid },
      },
    ],
  };
}

export async function runSingleBatch(batch, { full = false } = {}) {
  const action = batch?.steps?.[0]?.action;
  const timeoutMs = action ? timeoutMsForAction(action) : undefined;
  const raw = await executeBatch(batch, timeoutMs ? { timeoutMs } : {});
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