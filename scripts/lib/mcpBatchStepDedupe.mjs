/**
 * Client-side duplicate step collapse (parity with shared/mcp/batch_step_dedupe.py).
 * Complements plan_get coalesce — same action+params fingerprint, keep first step.
 */

/**
 * @param {{ steps?: unknown[] } | null | undefined} batch
 */
export function dedupeBatchStepsInBatch(batch) {
  const steps = batch?.steps;
  if (!Array.isArray(steps) || steps.length < 2) {
    return { batch, dropped: 0 };
  }

  const seen = new Set();
  const next = [];
  let dropped = 0;

  for (const step of steps) {
    if (!step || typeof step !== 'object') {
      next.push(step);
      continue;
    }
    const fp = stepFingerprint(step);
    if (seen.has(fp)) {
      dropped += 1;
      continue;
    }
    seen.add(fp);
    next.push(step);
  }

  if (dropped === 0) {
    return { batch, dropped: 0 };
  }
  return { batch: { ...batch, steps: next }, dropped };
}

/** @param {{ action?: string; params?: Record<string, unknown> }} step */
function stepFingerprint(step) {
  const action = String(step.action || '').trim();
  const params = step.params && typeof step.params === 'object' ? step.params : {};
  let blob;
  try {
    blob = stableJson(params);
  } catch {
    blob = String(params);
  }
  return `${action}\0${blob}`;
}

/** @param {unknown} value */
function stableJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableJson(v)).join(',')}]`;
  }
  const obj = /** @type {Record<string, unknown>} */ (value);
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(',')}}`;
}