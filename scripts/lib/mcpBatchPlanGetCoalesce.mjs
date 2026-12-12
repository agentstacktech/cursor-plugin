/**
 * Client-side dedupe for repeated agents.plan_get in one execute batch (W2.2 / log 094533).
 * Server coalesces too; this avoids shipping 8–11 identical plan_get steps from ad-hoc multi scripts.
 */

/**
 * @param {import('./mcpOpPresets.mjs').platformIntakeTailBatch extends (...args: any) => infer R ? R : never} batch
 */
export function coalesceDuplicatePlanGetInBatch(batch) {
  const steps = batch?.steps;
  if (!Array.isArray(steps) || steps.length < 2) return { batch, dropped: 0 };

  const keepIndex = new Map();
  const dropIndices = new Set();
  const idMap = new Map();

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step?.action !== 'agents.plan_get') continue;
    const fp = planGetFingerprint(step.params);
    if (!fp) continue;
    const prev = keepIndex.get(fp);
    if (prev !== undefined) {
      dropIndices.add(i);
      if (step.id && steps[prev]?.id) idMap.set(String(step.id), String(steps[prev].id));
      continue;
    }
    keepIndex.set(fp, i);
  }

  if (dropIndices.size === 0) return { batch, dropped: 0, idMap };

  const nextSteps = steps
    .filter((_, i) => !dropIndices.has(i))
    .map((step) => {
      if (!Array.isArray(step.dependsOn) || !step.dependsOn.length) return step;
      return {
        ...step,
        dependsOn: step.dependsOn.map((id) => idMap.get(String(id)) || id),
      };
    });
  return {
    batch: { ...batch, steps: nextSteps },
    dropped: dropIndices.size,
    idMap,
  };
}

/** @param {Record<string, unknown>} params */
function planGetFingerprint(params) {
  if (!params || typeof params !== 'object') return '';
  const p = params;
  return JSON.stringify({
    project_id: p.project_id ?? '',
    detail: p.detail ?? 'compact',
    home: p.home ?? 'project',
    env_uuid: p.env_uuid ?? p.generation_env_uuid ?? '',
    node_id: p.node_id ?? '',
    page_id: p.page_id ?? '',
    limit: p.limit ?? '',
    projection: p.projection ?? '',
    public_summary: p.public_summary ?? false,
  });
}