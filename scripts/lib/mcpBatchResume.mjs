/**
 * Resume partial_success batches from a saved --full envelope.
 */
import { responseSteps } from './mcpIntakePhased.mjs';

export function stepsFromFailedEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object') return null;
  const idx =
    envelope.failed_step_index ??
    envelope.data?.failed_step_index ??
    envelope.failed_step;
  const steps = responseSteps(envelope);
  if (idx == null || idx < 0 || !steps.length) return null;
  const n = Number(idx);
  if (!Number.isFinite(n) || n >= steps.length) return null;
  return steps.slice(n).map((s, i) => ({
    id: s.id || `resume-${i}`,
    action: s.action,
    params: s.params || {},
  }));
}