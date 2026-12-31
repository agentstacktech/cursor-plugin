/**
 * Operator batch split policy (hosting caps + hub/tenant scope) — shared by mcp-execute.
 * Align caps with server `batch_envelope` hosting sync limits where applicable.
 */

export const HOSTING_PUT_CAP = 4;
export const HOSTING_PATCH_CAP = 5;
/** Align with shared/mcp/execute_budget.py HOSTING_SYNC_MULTI_GREP_CAP */
export const HOSTING_GREP_CAP = 2;

const HOSTING_GREP_ACTIONS = new Set([
  'hosting.bucket.grep',
  'hosting.bucket.search',
  'hosting.workspace.grep',
  'hosting.workspace.files.grep',
  'hosting.files.grep',
]);

export function isHostingGrepAction(action) {
  return HOSTING_GREP_ACTIONS.has(String(action || '').trim());
}

/** Split read/execute batches when grep steps exceed server sync cap (avoids hosting_batch_grep_cap_exceeded). */
export function splitHostingGrepSteps(batch, cap = HOSTING_GREP_CAP) {
  const steps = Array.isArray(batch?.steps) ? batch.steps : [];
  const greps = [];
  const rest = [];
  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    if (isHostingGrepAction(step.action)) greps.push(step);
    else rest.push(step);
  }
  if (greps.length <= cap) return null;
  const chunks = [];
  for (let i = 0; i < greps.length; i += cap) {
    chunks.push(greps.slice(i, i + cap));
  }
  const executes = chunks.map((chunk, idx) => ({
    ...batch,
    steps: idx === chunks.length - 1 ? [...chunk, ...rest] : [...chunk],
  }));
  return executes.length > 1 ? executes : null;
}

export function splitHostingPatchSteps(batch, cap = HOSTING_PATCH_CAP) {
  const steps = Array.isArray(batch?.steps) ? batch.steps : [];
  const patches = [];
  const rest = [];
  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    const act = String(step.action || '');
    if (act === 'hosting.bucket.file.patch' || act === 'hosting.workspace.file.patch') {
      patches.push(step);
    } else rest.push(step);
  }
  if (patches.length <= cap) return null;
  const chunks = [];
  for (let i = 0; i < patches.length; i += cap) {
    chunks.push(patches.slice(i, i + cap));
  }
  const executes = chunks.map((chunk, idx) => ({
    ...batch,
    steps: idx === chunks.length - 1 ? [...chunk, ...rest] : [...chunk],
  }));
  return executes.length > 1 ? executes : null;
}

export function splitHostingPutSteps(batch, { cap = HOSTING_PUT_CAP, onePerExecute = false } = {}) {
  const steps = Array.isArray(batch?.steps) ? batch.steps : [];
  const puts = [];
  const rest = [];
  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    if (String(step.action || '') === 'hosting.workspace.file.put') puts.push(step);
    else rest.push(step);
  }
  if (puts.length <= cap && !onePerExecute) return null;
  if (puts.length <= 1) return null;
  const size = onePerExecute ? 1 : cap;
  const chunks = [];
  for (let i = 0; i < puts.length; i += size) {
    chunks.push(puts.slice(i, i + size));
  }
  const executes = chunks.map((chunk, idx) => ({
    ...batch,
    steps: idx === chunks.length - 1 ? [...chunk, ...rest] : [...chunk],
  }));
  return executes.length > 1 ? executes : null;
}

export function splitHubTenantBatch(batch, tenantPid, hubActions, ecosystemPid = 1) {
  const hub = new Set(hubActions || []);
  const hubSteps = [];
  const tenantSteps = [];
  for (const step of batch.steps || []) {
    if (!step || typeof step !== 'object') continue;
    const sp = Number(step.params?.project_id || tenantPid);
    const act = String(step.action || '');
    if (hub.has(act) && sp === ecosystemPid) hubSteps.push(step);
    else tenantSteps.push(step);
  }
  if (!hubSteps.length || !tenantSteps.length) return null;
  return [
    {
      ...batch,
      context: { ...(batch.context || {}), project_id: ecosystemPid },
      steps: hubSteps,
    },
    {
      ...batch,
      context: { ...(batch.context || {}), project_id: tenantPid },
      steps: tenantSteps,
    },
  ];
}