/**
 * WG mutate helpers — CAS revision prefetch (single code path).
 */

import { phaseLog } from './mcpIntakePhased.mjs';
import { executeBatch } from './mcpOperatorSession.mjs';
import { planRevisionFromExecute } from './mcpOpStepData.mjs';
import { timeoutMsForAction } from './mcpOpTimeout.mjs';
import { wgPlanRevisionBatch } from './mcpWgPresets.mjs';

export async function prefetchPlanRevision(projectId) {
  const revRaw = await executeBatch(wgPlanRevisionBatch(projectId), {
    timeoutMs: timeoutMsForAction('agents.plan_get'),
  });
  return planRevisionFromExecute(revRaw);
}

/**
 * @param {number} projectId
 * @param {Record<string, unknown>} params — mutated in place when revision prefetched
 * @param {string} label — log prefix (wg-claim / wg-patch)
 */
export async function ensureIfMatchRevision(projectId, params, label) {
  if (params.if_match_revision !== undefined) return params;
  phaseLog(`${label}: prefetch revision …`);
  const revision = await prefetchPlanRevision(projectId);
  if (revision === undefined) {
    const err = new Error('plan_revision_unavailable');
    err.code = 'EREVISION';
    throw err;
  }
  params.if_match_revision = revision;
  phaseLog(`${label}: if_match_revision=${revision}`);
  return params;
}