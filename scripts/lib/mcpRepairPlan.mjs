/**
 * WG plan_propose → plan_apply_proposal with CAS retry (repair_plan, decompose_node, …).
 */
import { executeBatch } from './mcpOperatorSession.mjs';
import { planRevisionFromExecute } from './mcpOpStepData.mjs';
import { responseSteps } from './mcpIntakePhased.mjs';
import { stepResultData } from './mcpCompactSummary.mjs';
import { operatorBatchOptions } from './mcpOpPresets.mjs';

function proposalFromEnvelope(envelope) {
  const steps = responseSteps(envelope);
  for (const step of steps) {
    if (step?.action !== 'agents.plan_propose') continue;
    const data = stepResultData(step);
    const prop =
      data?.proposal ?? data?.data?.proposal ?? data?.steps?.[0]?.result?.data?.proposal;
    if (prop) return prop;
  }
  const collapsed = envelope?.data;
  if (collapsed?.proposal) return collapsed.proposal;
  return null;
}

/**
 * @param {number} projectId
 * @param {{ node_id: string, mode?: string }} params
 */
export async function runRepairPlan(projectId, params) {
  const pid = Number(projectId);
  const nodeId = params.node_id;
  if (!nodeId) throw new Error('node_id required for repair-plan');

  const proposeBatch = {
    context: { project_id: pid },
    options: operatorBatchOptions('mcp-op repair-plan propose'),
    steps: [
      {
        id: 'propose',
        action: 'agents.plan_propose',
        params: {
          project_id: pid,
          mode: params.mode || 'repair_plan',
          node_id: nodeId,
        },
      },
    ],
  };
  const proposeEnv = await executeBatch(proposeBatch);
  const prop = proposalFromEnvelope(proposeEnv);
  if (!prop) {
    const err =
      proposeEnv?.error_code ||
      proposeEnv?.steps?.[0]?.error_code ||
      proposeEnv?.error?.code ||
      'proposal_missing';
    return {
      ok: false,
      node_id: nodeId,
      error_code: err,
      propose: proposeEnv,
    };
  }

  let revision = prop.base_graph_revision ?? planRevisionFromExecute(proposeEnv);
  const applyParams = {
    project_id: pid,
    proposal: prop,
    if_match_revision: revision,
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const applyBatch = {
      context: { project_id: pid },
      options: operatorBatchOptions('mcp-op repair-plan apply'),
      steps: [
        {
          id: 'apply',
          action: 'agents.plan_apply_proposal',
          params: applyParams,
        },
      ],
    };
    const applyEnv = await executeBatch(applyBatch);
    const steps = responseSteps(applyEnv);
    const applyStep = steps.find((s) => s?.action === 'agents.plan_apply_proposal');
    const conflict =
      applyStep?.error_code === 'revision_conflict' ||
      applyStep?.error_code === 'plan_revision_conflict' ||
      applyStep?.error_code === 'if_match_revision_mismatch';
    if (!conflict || attempt > 0) {
      return {
        node_id: nodeId,
        proposal_id: prop.proposal_id,
        base_revision: revision,
        apply: applyEnv,
      };
    }
    const revBatch = {
      context: { project_id: pid },
      options: operatorBatchOptions('mcp-op repair-plan revision'),
      steps: [
        {
          id: 'plan',
          action: 'agents.plan_get',
          params: { project_id: pid, detail: 'summary' },
        },
      ],
    };
    revision = planRevisionFromExecute(await executeBatch(revBatch));
    applyParams.if_match_revision = revision;
  }
  throw new Error('repair-plan apply failed after revision retry');
}