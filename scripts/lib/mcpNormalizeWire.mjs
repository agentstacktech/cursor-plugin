/**
 * Unwrap single-step execute envelopes when compact finalization left root `data` null.
 */
import { stepResultData } from './mcpCompactSummary.mjs';
import { pickHoistedBacklogFields } from './mcpWireHoistKeys.mjs';

/**
 * @param {object | null | undefined} out
 * @returns {object | null | undefined}
 */
export function normalizeSingleExecuteEnvelope(out) {
  if (!out || typeof out !== 'object') return out;

  const rootData = out.data;
  if (rootData && typeof rootData === 'object' && !Array.isArray(rootData)) {
    if (
      rootData.data &&
      typeof rootData.data === 'object' &&
      !Array.isArray(rootData.data) &&
      (rootData.orphan_count === undefined && rootData.open_count === undefined)
    ) {
      return { ...out, data: rootData.data };
    }
    return out;
  }

  if (rootData !== null && rootData !== undefined) return out;

  const hoisted = pickHoistedBacklogFields(out);
  if (Object.keys(hoisted).length > 0) {
    return { ...out, data: hoisted };
  }

  const capData = out.capability_result?.data;
  if (capData && typeof capData === 'object' && !Array.isArray(capData)) {
    return { ...out, data: capData };
  }

  const steps = out.data?.steps ?? out.steps;
  if (Array.isArray(steps) && steps.length === 1) {
    const step = steps[0];
    if (String(step?.status || '').toLowerCase() === 'success') {
      const payload = stepResultData(step);
      if (payload && typeof payload === 'object') {
        return { ...out, data: payload };
      }
    }
  }

  return out;
}