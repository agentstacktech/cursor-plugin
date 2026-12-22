/**
 * Conservative coalescing for adjacent anonymous agents.plan_get rows.
 * Named steps and batches with references keep their full step identity.
 *
 * @deprecated Server ingress coalesces plan_get — keep for regression tests only.
 */

function containsStepReference(value, seen = new Set()) {
  if (typeof value === 'string') return value.includes('{{');
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => containsStepReference(item, seen));
  }
  const record = /** @type {Record<string, unknown>} */ (value);
  if (typeof record.from === 'string' && record.from.trim()) return true;
  if (Object.prototype.hasOwnProperty.call(record, '$ref')) return true;
  return Object.values(record).some((item) => containsStepReference(item, seen));
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const record = /** @type {Record<string, unknown>} */ (value);
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
}

/**
 * @param {import('./mcpOpPresets.mjs').platformIntakeTailBatch extends (...args: any) => infer R ? R : never} batch
 */
export function coalesceDuplicatePlanGetInBatch(batch) {
  const steps = batch?.steps;
  if (!Array.isArray(steps) || steps.length < 2) return { batch, dropped: 0 };

  // Removing anonymous rows changes step_N IDs. The step contract is deliberately
  // allowlisted: future metadata may add dependencies, conditions, or receipt
  // semantics, so unknown fields must keep the original rows intact.
  if (
    steps.some(
      (step) => {
        if (!step || typeof step !== 'object' || Array.isArray(step)) return true;
        if (Object.keys(step).some((key) => key !== 'action' && key !== 'params')) return true;
        return containsStepReference(step);
      },
    ) ||
    containsStepReference(batch)
  ) {
    return { batch, dropped: 0 };
  }

  const nextSteps = [];
  let previousFingerprint = null;
  let dropped = 0;
  for (const step of steps) {
    if (step?.action !== 'agents.plan_get') {
      nextSteps.push(step);
      previousFingerprint = null;
      continue;
    }
    let fingerprint = null;
    try {
      fingerprint = stableJson(step.params ?? {});
    } catch {
      // Non-JSON/cyclic inputs keep their independent step semantics.
    }
    if (fingerprint !== null && fingerprint === previousFingerprint) {
      dropped += 1;
      continue;
    }
    nextSteps.push(step);
    previousFingerprint = fingerprint;
  }

  if (dropped === 0) return { batch, dropped: 0 };
  return { batch: { ...batch, steps: nextSteps }, dropped };
}
