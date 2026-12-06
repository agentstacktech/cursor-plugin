/**
 * Resume partial_success batches from a saved --full envelope.
 */
import { responseSteps } from './mcpIntakePhased.mjs';

export function firstFailedStepIndex(steps) {
  if (!Array.isArray(steps) || !steps.length) return null;
  const idx = steps.findIndex((s) => s?.status === 'error');
  return idx >= 0 ? idx : null;
}

export function stepsFromFailedEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object') return null;
  const steps = responseSteps(envelope);
  if (!steps.length) return null;
  let idx =
    envelope.failed_step_index ??
    envelope.data?.failed_step_index ??
    envelope.failed_step;
  if (idx == null) {
    idx = firstFailedStepIndex(steps);
  }
  if (idx == null || idx < 0) return null;
  const n = Number(idx);
  if (!Number.isFinite(n) || n >= steps.length) return null;
  return steps.slice(n).map((s, i) => ({
    id: s.id || `resume-${i}`,
    action: s.action,
    params: s.params || {},
  }));
}