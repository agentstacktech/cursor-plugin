/**
 * Tenant generation supply — one HTTP per step (execute_budget compliant).
 * Gene: repo.ops.ecosystem_safe_cycle.gen1
 */
import { paramsFromTail } from './mcpOpParams.mjs';
import { operatorBatchOptions } from './mcpOpPresets.mjs';

export function tenantCycleParamsFromTail(projectId, tail, { requireEnv = true } = {}) {
  const p = paramsFromTail(projectId, tail);
  if (requireEnv && !p.env_uuid) {
    throw new Error('env_uuid required for tenant generation cycle');
  }
  return p;
}

/** @param {number} pid @param {object} params @param {string} through gates|diff|promote */
export function safeCycleSteps(pid, params, through) {
  const base = { project_id: pid, ...params };
  const steps = [
    {
      id: 'diff',
      action: 'generation.diff_vs_prod',
      params: { ...base },
    },
  ];
  if (through === 'diff') return steps;
  steps.push({
    id: 'gates',
    action: 'generation.gates',
    params: { ...base },
  });
  if (through === 'gates') return steps;
  steps.push({
    id: 'promote',
    action: 'generation.promote',
    params: { ...base },
  });
  return steps;
}

export function safeCycleBatch(pid, params, through, trace) {
  return {
    context: { project_id: pid },
    options: operatorBatchOptions(trace || `mcp-op safe-cycle ${through}`),
    steps: safeCycleSteps(pid, params, through),
  };
}

export function tenantSnapshotBatch(pid, params) {
  return {
    context: { project_id: pid },
    options: operatorBatchOptions('mcp-op tenant-snapshot'),
    steps: [
      {
        id: 'supply',
        action: 'generation.supply_status',
        params: { project_id: pid, ...params },
      },
    ],
  };
}