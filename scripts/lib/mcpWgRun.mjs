/**
 * WG mutate helpers — CAS revision prefetch (single code path).
 */

import { phaseLog, responseSteps } from './mcpIntakePhased.mjs';
import { executeBatch } from './mcpOperatorSession.mjs';
import { stepResultData } from './mcpCompactSummary.mjs';
import { planRevisionFromExecute } from './mcpOpStepData.mjs';
import { timeoutMsForAction } from './mcpOpTimeout.mjs';
import { wgPlanRevisionBatch } from './mcpWgPresets.mjs';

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

/** @param {number} projectId */
async function prefetchDefaultClaimAgentId(projectId) {
  const raw = await executeBatch(
    {
      context: { project_id: projectId },
      options: { stopOnError: true, goal: 'mcp-op wg-claim agents.list' },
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
  const steps = responseSteps(raw);
  for (const step of steps) {
    if (step?.action !== 'agents.list' || step?.status !== 'success') continue;
    const id = defaultClaimAgentIdFromList(stepResultData(step));
    if (id) return id;
  }
  return undefined;
}

export async function prefetchPlanRevision(projectId) {
  const revRaw = await executeBatch(wgPlanRevisionBatch(projectId), {
    timeoutMs: timeoutMsForAction('agents.plan_get'),
  });
  return planRevisionFromExecute(revRaw);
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
  if (revision === undefined) {
    const err = new Error('plan_revision_unavailable');
    err.code = 'EREVISION';
    throw err;
  }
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
  const agentId = await prefetchDefaultClaimAgentId(projectId);
  if (!agentId) {
    const err = new Error('claim_agent_unavailable');
    err.code = 'EAGENT';
    throw err;
  }
  params.agent_id = agentId;
  phaseLog(`${label}: agent_id=${agentId}`);
  return params;
}