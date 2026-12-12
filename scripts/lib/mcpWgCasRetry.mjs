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