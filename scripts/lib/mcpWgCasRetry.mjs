/**
 * One-shot CAS retry for operator plan_patch batches (W9 / QA pid 921015).
 */

import { extractFailedStepMeta } from './mcpOpUiOutcome.mjs';

/** @param {unknown} raw */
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
export async function runPlanPatchBatchWithCasRetry(buildBatch, runSingleBatch, opts = {}) {
  const { full, phaseLog = () => {}, label = 'plan_patch', maxAttempts = 3, retryDelayMs = 1200 } =
    opts;
  let result = await runSingleBatch(await buildBatch(), { full });
  let attempt = 1;
  while (
    attempt < maxAttempts &&
    result.compact?.ok === false &&
    executeRawFailedWithPlanRevisionConflict(result.raw)
  ) {
    phaseLog(
      `${label}: plan_revision_conflict — retry ${attempt}/${maxAttempts - 1} after ${retryDelayMs}ms`,
    );
    await new Promise((r) => setTimeout(r, retryDelayMs));
    attempt += 1;
    result = await runSingleBatch(await buildBatch(), { full });
  }
  return result;
}