/**
 * Work Graph operator batches — sequential HTTP, no deploy/logs JSON.
 * Spine: docs/operations/MCP_WORK_LOOP_V1.md
 * Gene: repo.plugins.operator_mcp_cli.gen1
 */

/** Shared compact poll params (intake tail + wg-loop + work-next). */
export function compactPlanGetParams(pid, overrides = {}) {
  return { project_id: pid, detail: 'compact', limit: 1, ...overrides };
}

export function compactWorkNextParams(pid, overrides = {}) {
  return {
    project_id: pid,
    detail: 'compact',
    include_execution_eligibility: true,
    expand: ['orphan_backlog_top3'],
    ...overrides,
  };
}

/** @param {number} pid */
export function wgPlanRevisionBatch(pid = 1) {
  return {
    context: { project_id: pid },
    options: { stopOnError: true, goal: 'mcp-op wg revision' },
    steps: [
      {
        id: 'revision',
        action: 'agents.plan_get',
        params: { project_id: pid, detail: 'summary', limit: 0 },
      },
    ],
  };
}

/**
 * plan_get (compact) → work_next (compact) — correct prefetch order, separate timeouts.
 * @param {number} pid
 * @param {{ plan?: object, work_next?: object }} [overrides]
 */
export function wgLoopSteps(pid = 1, overrides = {}) {
  return [
    {
      id: 'plan',
      action: 'agents.plan_get',
      params: compactPlanGetParams(pid, overrides.plan || {}),
    },
    {
      id: 'wg',
      action: 'agents.work_next',
      params: compactWorkNextParams(pid, overrides.work_next || {}),
    },
  ];
}

export function wgLoopBatch(pid = 1, overrides = {}) {
  return {
    context: { project_id: pid },
    options: { stopOnError: true, goal: 'mcp-op wg loop' },
    steps: wgLoopSteps(pid, overrides),
  };
}

/** Heavy body read — explicit, not on every poll. */
export function wgPlanBodyBatch(pid, nodeId, extra = {}) {
  return {
    context: { project_id: pid },
    options: { stopOnError: true, goal: 'mcp-op wg plan-body' },
    steps: [
      {
        id: 'body',
        action: 'agents.plan_get',
        params: {
          project_id: pid,
          detail: 'body',
          node_id: nodeId,
          max_depth: 0,
          ...extra,
        },
      },
    ],
  };
}