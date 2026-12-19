/**
 * WG mutate helpers — CAS revision prefetch (single code path).
 */

import { phaseLog, responseSteps } from './mcpIntakePhased.mjs';
import { executeBatch } from './mcpOperatorSession.mjs';
import { stepResultData } from './mcpCompactSummary.mjs';
import {
  nodeStatusFromPlanGetData,
  planRevisionFromData,
  planRevisionFromExecute,
} from './mcpOpStepData.mjs';
import { timeoutMsForAction } from './mcpOpTimeout.mjs';
import { operatorBatchOptions } from './mcpOpPresets.mjs';
import { wgPlanRevisionBatch } from './mcpWgPresets.mjs';
import { paramsFromTail } from './mcpOpParams.mjs';
import {
  buildArchiveOpsForChildIds,
  buildOperatorCloseOpsForIds,
  planOperatorCloseParamsFromTail,
} from './mcpWorkGraphCli.mjs';

function agentsListItemsFromData(data) {
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.agents)) return data.agents;
  return [];
}

function agentsListItemsFromStep(step) {
  const fromData = agentsListItemsFromData(stepResultData(step));
  if (fromData.length) return fromData;
  return agentsListItemsFromData(step?.result?.data);
}

/** Collapsed single-step execute puts ``items`` on ``data``, not ``steps[]``. */
export function agentsListItemsFromExecute(raw) {
  for (const step of responseSteps(raw)) {
    if (step?.action && step.action !== 'agents.list') continue;
    const items = agentsListItemsFromStep(step);
    if (items.length) return items;
  }
  const collapsed = agentsListItemsFromData(raw?.data);
  if (collapsed.length) return collapsed;
  return agentsListItemsFromData(raw);
}

function defaultClaimAgentIdFromList(data) {
  const items = data?.items ?? data?.agents;
  if (!Array.isArray(items) || !items.length) return undefined;
  const live = items.filter((row) => String(row?.status || '').toLowerCase() === 'live');
  const pool = live.length ? live : items;
  const orchestrator = pool.find((row) =>
    /project orchestrator/i.test(String(row?.title || row?.name || '')),
  );
  const pick = orchestrator || pool[0];
  const id = pick?.uuid || pick?.entity_id || pick?.id;
  return id ? String(id) : undefined;
}

async function prefetchClaimAgentIdFromList(projectId) {
  const raw = await executeBatch(
    {
      context: { project_id: projectId },
      options: operatorBatchOptions('mcp-op wg-claim agents.list'),
      steps: [
        {
          id: 'agents',
          action: 'agents.list',
          params: { project_id: projectId, limit: 20 },
        },
      ],
    },
    { timeoutMs: timeoutMsForAction('agents.list') },
  );
  const items = agentsListItemsFromExecute(raw);
  const id = defaultClaimAgentIdFromList(items.length ? { items } : raw?.data);
  if (id) return id;
  return undefined;
}

async function prefetchClaimAgentIdFromWorkNext(projectId) {
  const wnRaw = await executeBatch(
    {
      context: { project_id: projectId },
      options: { ...operatorBatchOptions('mcp-op wg-claim work_next agent_id'), stopOnError: false },
      steps: [
        {
          id: 'wn',
          action: 'agents.work_next',
          params: {
            project_id: projectId,
            detail: 'full',
            include_execution_eligibility: true,
          },
        },
      ],
    },
    { timeoutMs: timeoutMsForAction('agents.work_next') },
  );
  const rows = [];
  for (const step of responseSteps(wnRaw)) {
    if (step?.action !== 'agents.work_next' || step?.status !== 'success') continue;
    rows.push(stepResultData(step));
  }
  if (!rows.length && wnRaw?.data && typeof wnRaw.data === 'object') {
    rows.push(wnRaw.data);
  }
  for (const data of rows) {
    const aid = data?.next_action?.params?.agent_id;
    if (aid !== undefined && aid !== null && String(aid).trim()) {
      return String(aid).trim();
    }
    const candidates = data?.work_candidates;
    if (Array.isArray(candidates)) {
      for (const row of candidates) {
        const fromClaim = row?.claim_params?.params?.agent_id;
        if (fromClaim !== undefined && fromClaim !== null && String(fromClaim).trim()) {
          return String(fromClaim).trim();
        }
      }
    }
  }
  return undefined;
}

/** @param {number} projectId */
export async function resolveOperatorAgentId(projectId) {
  const envDefault = String(process.env.AGENTSTACK_OPERATOR_CLAIM_AGENT_ID || '').trim();
  if (envDefault) return envDefault;
  return prefetchDefaultClaimAgentId(projectId);
}

/**
 * work_next held-lease continuation needs the same caller id as plan_claim.
 * Missing fleet id leaves the poll anonymous — do not fail the read.
 * @param {number} projectId
 * @param {Record<string, unknown>} params
 * @param {string} label
 */
export async function attachOperatorWorkNextAgentId(projectId, params, label) {
  if (params.agent_id !== undefined && params.agent_id !== null && String(params.agent_id).trim()) {
    return params;
  }
  try {
    const agentId = await resolveOperatorAgentId(projectId);
    if (agentId) {
      params.agent_id = agentId;
      phaseLog(`${label}: work_next agent_id=${agentId}`);
    }
  } catch {
    /* anonymous compact poll remains valid */
  }
  return params;
}

/** @param {number} projectId */
async function prefetchDefaultClaimAgentId(projectId) {
  const workNextFirst =
    String(process.env.AGENTSTACK_MCP_CLAIM_PREFETCH_WORK_NEXT_FIRST || '').trim() === '1';
  if (workNextFirst) {
    try {
      const fromWn = await prefetchClaimAgentIdFromWorkNext(projectId);
      if (fromWn) return fromWn;
    } catch {
      /* fall through */
    }
  }
  try {
    const fromList = await prefetchClaimAgentIdFromList(projectId);
    if (fromList) return fromList;
  } catch {
    /* fall through */
  }
  if (workNextFirst) return undefined;
  try {
    return await prefetchClaimAgentIdFromWorkNext(projectId);
  } catch {
    return undefined;
  }
}

function throwRevisionPrefetchError(revRaw) {
  const probe = revRaw?.error ?? revRaw?.data?.error ?? revRaw;
  const msg =
    typeof probe === 'object'
      ? JSON.stringify(probe.message ?? probe.code ?? probe).slice(0, 320)
      : String(probe || 'plan_revision_unavailable');
  const busy = /server_busy|pool_saturated|database_pool/i.test(msg);
  const err = new Error(
    busy
      ? 'server_busy — retry wg-revision / wg-operator-close in 1–2 min'
      : 'plan_revision_unavailable',
  );
  err.code = busy ? 'EBUSY' : 'EREVISION';
  throw err;
}

export async function prefetchPlanRevision(projectId) {
  const revTimeoutOverride = Number(process.env.AGENTSTACK_MCP_PLAN_REVISION_TIMEOUT_MS || 0);
  const revRaw = await executeBatch(wgPlanRevisionBatch(projectId), {
    timeoutMs:
      revTimeoutOverride > 0 ? revTimeoutOverride : timeoutMsForAction('agents.plan_get'),
  });
  const revision = planRevisionFromExecute(revRaw);
  if (revision === undefined) {
    throwRevisionPrefetchError(revRaw);
  }
  return revision;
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
  params.if_match_revision = revision;
  phaseLog(`${label}: if_match_revision=${revision}`);
  return params;
}

/**
 * plan_claim requires agent_id; operator CLI has no fleet bind — pick live Project Orchestrator.
 * @param {number} projectId
 * @param {Record<string, unknown>} params — mutated in place when agent prefetched
 * @param {string} label — log prefix (wg-claim)
 */
export async function ensureClaimAgentId(projectId, params, label) {
  if (params.agent_id !== undefined && params.agent_id !== null && String(params.agent_id).trim()) {
    return params;
  }
  phaseLog(`${label}: prefetch agent_id …`);
  let agentId = await resolveOperatorAgentId(projectId);
  const nodeIds = params.node_ids;
  const ensureNode =
    Array.isArray(nodeIds) && nodeIds.length
      ? String(nodeIds[0] || '').trim()
      : '';
  if (!agentId && ensureNode) {
    try {
      const ensureRaw = await executeBatch(
        {
          context: { project_id: projectId },
          options: operatorBatchOptions('mcp-op wg-claim ensure_agent'),
          steps: [
            {
              id: 'ensure',
              action: 'agents.ensure_agent',
              params: { project_id: projectId, node_id: ensureNode, create: false },
            },
          ],
        },
        { timeoutMs: timeoutMsForAction('agents.ensure_agent') },
      );
      for (const step of responseSteps(ensureRaw)) {
        if (step?.action !== 'agents.ensure_agent' || step?.status !== 'success') continue;
        const row = stepResultData(step);
        const aid = row?.agent_id;
        if (aid !== undefined && aid !== null && String(aid).trim()) {
          agentId = String(aid).trim();
          break;
        }
      }
    } catch {
      /* fall through */
    }
  }
  if (!agentId) {
    const envDefault = String(process.env.AGENTSTACK_OPERATOR_CLAIM_AGENT_ID || '').trim();
    if (envDefault) {
      agentId = envDefault;
      phaseLog(`${label}: agent_id=${agentId} (AGENTSTACK_OPERATOR_CLAIM_AGENT_ID)`);
    }
  }
  if (!agentId) {
    const err = new Error('claim_agent_unavailable');
    err.code = 'EAGENT';
    err.message =
      'Could not resolve fleet agent_id — pass agent_id= or set AGENTSTACK_OPERATOR_CLAIM_AGENT_ID';
    throw err;
  }
  params.agent_id = agentId;
  phaseLog(`${label}: agent_id=${agentId}`);
  return params;
}

/**
 * plan_get node slice → current status + revision (operator_closure CAS).
 * @param {number} projectId
 * @param {string} nodeId
 */
/** Execution child ids under a parent (cards slice, max_depth 2). */
export async function prefetchOperatorParentChildIds(projectId, parentId) {
  const pid = String(parentId || '').trim();
  if (!pid) {
    const err = new Error('node_id required');
    err.code = 'EARGS';
    throw err;
  }
  const raw = await executeBatch(
    {
      context: { project_id: projectId },
      options: operatorBatchOptions('prefetch parent children'),
      steps: [
        {
          id: 'slice',
          action: 'agents.plan_get',
          params: {
            project_id: projectId,
            node_id: pid,
            max_depth: 2,
            detail: 'cards',
            limit: 32,
          },
        },
      ],
    },
    { timeoutMs: timeoutMsForAction('agents.plan_get') },
  );
  const steps = responseSteps(raw);
  for (const step of steps) {
    if (step?.action !== 'agents.plan_get' || step?.status !== 'success') continue;
    const data = stepResultData(step);
    const roots = data?.task_list?.tasks ?? data?.tasks ?? [];
    const out = [];
    const walk = (nodes) => {
      for (const row of nodes || []) {
        if (!row || typeof row !== 'object') continue;
        const id = String(row.id || '').trim();
        const parent = String(row.parent_id || '').trim();
        if (parent === pid && id) out.push(id);
        if (Array.isArray(row.children) && row.children.length) walk(row.children);
      }
    };
    walk(roots);
    for (const row of roots) {
      if (!row || typeof row !== 'object') continue;
      if (String(row.id || '').trim() !== pid) continue;
      if (Array.isArray(row.children)) {
        for (const ch of row.children) {
          const cid = String(ch?.id || '').trim();
          if (cid) out.push(cid);
        }
      }
    }
    return [...new Set(out.filter(Boolean))];
  }
  return [];
}

/**
 * Prod rollup: close open children → parent close → archive children + parent on has_children.
 */
export async function runOperatorParentRollup(
  projectId,
  tail,
  { runSingleBatch, runPlanPatchBatchWithCasRetry, resolvePlanPatchBatch, full, phaseLog },
) {
  const params = paramsFromTail(projectId, tail);
  const parentId = String(params.node_id || '').trim();
  const evidence = params.evidence ?? params.completion_note ?? params.gate_evidence;
  if (!parentId || !evidence) {
    const err = new Error('node_id= and evidence= required');
    err.code = 'EARGS';
    throw err;
  }
  const childIds = await prefetchOperatorParentChildIds(projectId, parentId);
  const fromChild = params.from_status ?? params.status ?? 'pending';
  let fromParent = params.from_status ?? params.status ?? 'pending';
  try {
    const ctx = await prefetchOperatorCloseContext(projectId, parentId);
    fromParent = params.from_status ?? params.status ?? ctx.status ?? fromParent;
  } catch (prefErr) {
    phaseLog(
      `parent-rollup: close-context prefetch skipped (${prefErr?.code || prefErr?.message || prefErr})`,
    );
  }

  if (childIds.length) {
    const closeOps = buildOperatorCloseOpsForIds(childIds, evidence, { fromStatus: fromChild });
    if (closeOps.length && closeOps.length <= 48) {
      phaseLog(`parent-rollup: closing ${childIds.length} child row(s)`);
      await runPlanPatchBatchWithCasRetry(
        () =>
          resolvePlanPatchBatch(
            projectId,
            { ops: closeOps, evidence },
            'mcp-op wg-operator-parent-rollup children',
          ),
        runSingleBatch,
        { full, phaseLog, label: 'parent-rollup-children' },
      );
    }
  }

  const tryParent = async (label) => {
    const closeParams = await planOperatorCloseParamsFromTail(projectId, tail, {
      prefetchStatus: true,
    });
    closeParams.from_status = fromParent;
    return runPlanPatchBatchWithCasRetry(
      () => resolvePlanPatchBatch(projectId, closeParams, label),
      runSingleBatch,
      { full, phaseLog, label: 'parent-rollup-parent' },
    );
  };

  let parentResult = await tryParent('mcp-op wg-operator-parent-rollup parent');
  const patchStep = parentResult.raw?.data?.steps?.find((s) => s.id === 'patch') ??
    parentResult.raw?.steps?.find((s) => s.id === 'patch');
  const parentFail =
    patchStep &&
    (patchStep.ok === false ||
      String(patchStep.status || '').toLowerCase() !== 'success' ||
      patchStep.error_code === 'has_children');
  if (parentFail && childIds.length) {
    phaseLog('parent-rollup: has_children — archive terminal children then retry parent');
    const archOps = buildArchiveOpsForChildIds(childIds);
    await runPlanPatchBatchWithCasRetry(
      () =>
        resolvePlanPatchBatch(
          projectId,
          { ops: archOps },
          'mcp-op wg-operator-parent-rollup archive',
        ),
      runSingleBatch,
      { full, phaseLog, label: 'parent-rollup-archive' },
    );
    parentResult = await tryParent('mcp-op wg-operator-parent-rollup parent-retry');
  }
  return parentResult;
}

export async function prefetchOperatorCloseContext(projectId, nodeId) {
  const nid = String(nodeId || '').trim();
  if (!nid) {
    const err = new Error('node_id required');
    err.code = 'EARGS';
    throw err;
  }
  const revTimeoutOverride = Number(process.env.AGENTSTACK_MCP_PLAN_REVISION_TIMEOUT_MS || 0);
  const raw = await executeBatch(
    {
      context: { project_id: projectId },
      options: operatorBatchOptions('prefetch operator close context'),
      steps: [
        {
          id: 'slice',
          action: 'agents.plan_get',
          params: {
            project_id: projectId,
            node_id: nid,
            max_depth: 0,
            detail: 'compact',
            limit: 1,
          },
        },
      ],
    },
    {
      timeoutMs:
        revTimeoutOverride > 0 ? revTimeoutOverride : timeoutMsForAction('agents.plan_get'),
    },
  );
  const steps = responseSteps(raw);
  for (const step of steps) {
    if (step?.action !== 'agents.plan_get' || step?.status !== 'success') continue;
    const data = stepResultData(step);
    const revision = planRevisionFromData(data);
    const status = nodeStatusFromPlanGetData(data, nid);
    if (revision !== undefined) {
      return { revision, status: status ?? 'ready' };
    }
  }
  const revFallback = planRevisionFromExecute(raw);
  if (revFallback !== undefined) {
    return { revision: revFallback, status: 'ready' };
  }
  throwRevisionPrefetchError(raw);
}