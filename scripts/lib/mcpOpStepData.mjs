/**
 * Normalize execute step / envelope payloads for operator CLI.
 * Algorithm aligned with @agentstack/sdk batchStepData + parseMcpExecuteUiOutcome.
 */

import { stepResultData } from './mcpCompactSummary.mjs';
import { responseSteps } from './mcpIntakePhased.mjs';

/** @param {unknown} data plan_get payload */
export function planRevisionFromData(data) {
  if (!data || typeof data !== 'object') return undefined;
  const row = data;
  const candidates = [
    row.revision,
    row.task_list?.revision,
    row.summary?.revision,
    row.shape?.revision,
  ];
  for (const rev of candidates) {
    if (rev === undefined || rev === null) continue;
    const n = Number(rev);
    return Number.isFinite(n) ? n : rev;
  }
  return undefined;
}

/** Single-step or multi-step execute envelope. */
export function planRevisionFromExecute(executeResponse) {
  const steps = responseSteps(executeResponse);
  for (const step of steps) {
    if (step?.action !== 'agents.plan_get' || step?.status !== 'success') continue;
    const rev = planRevisionFromData(stepResultData(step));
    if (rev !== undefined) return rev;
  }
  const collapsed = executeResponse?.data;
  if (collapsed && typeof collapsed === 'object' && !Array.isArray(collapsed.steps)) {
    return planRevisionFromData(collapsed);
  }
  return undefined;
}