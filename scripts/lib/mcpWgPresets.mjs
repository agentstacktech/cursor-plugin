/**
 * Work Graph operator batches — sequential HTTP, no deploy/logs JSON.
 * Spine: docs/operations/MCP_WORK_LOOP_V1.md
 * Gene: repo.plugins.operator_mcp_cli.gen1
 */

import { operatorBatchOptions } from './mcpOpPresets.mjs';
import { defaultPlatformWorkGraphHome } from './mcpWorkGraphCli.mjs';

/** Shared compact poll params (wg-loop prefetch graph + work-next handoff). */
export function compactPlanGetParams(pid, overrides = {}) {
  return { project_id: pid, detail: 'compact', limit: 1, ...overrides };
}

/** Revision CAS only — intake tail / wg-revision (contour summary strip, no graph hydrate). */
export function revisionOnlyPlanGetParams(pid = 1, overrides = {}) {
  const home = defaultPlatformWorkGraphHome(pid, overrides.home);
  return {
    project_id: pid,
    detail: 'summary',
    limit: 0,
    ...overrides,
    ...(home ? { home } : {}),
  };
}

/** Writable graph revision for plan_patch CAS (graph_health, not plan_get summary). */
export function revisionOnlyGraphHealthParams(pid = 1, overrides = {}) {
  return { project_id: pid, ...overrides };
}

/**
 * Operator poll handoff — plan_get step shared by intake tail and wg-loop callers.
 * @param {number} pid
 * @param {{ id?: string, plan?: object }} [opts]
 */
export function wgOperatorHandoffPlanStep(pid = 1, opts = {}) {
  return {
    id: opts.id || 'plan',
    action: 'agents.plan_get',
    params: revisionOnlyPlanGetParams(pid, opts.plan || {}),
  };
}

/**
 * Work-next params for operator tail (rank_only + intake_only defer reclaim).
 * @param {number} pid
 * @param {Record<string, unknown>} [overrides]
 */
export function wgOperatorHandoffWorkNextParams(pid, overrides = {}) {
  return workNextParamsFromOperatorTail(pid, { intake_only: true, ...overrides });
}

/** Rank-only compact poll — skips fleet, eligibility index, and pid=1 orphan audit. */
export function compactWorkNextParams(pid, overrides = {}) {
  const home = defaultPlatformWorkGraphHome(pid, overrides.home);
  return {
    project_id: pid,
    detail: 'compact',
    rank_only: true,
    ...overrides,
    ...(home ? { home } : {}),
  };
}

/**
 * Second call after compact poll when packet needs claim/CAS (LIR-32 / W0-07).
 * Compact `work_next` may set `fleet_skipped`; do not claim on that packet alone.
 */
export function workNextFullHydrateParams(pid, overrides = {}) {
  return workNextWithEligibilityParams(pid, overrides);
}

/** Operator CLI default: compact rank_only unless tail asks for full eligibility. */
export function workNextParamsFromOperatorTail(pid, overrides = {}) {
  const o = { ...overrides };
  const detailFull = String(o.detail || '').toLowerCase() === 'full';
  const elig =
    o.include_execution_eligibility === true ||
    String(o.include_execution_eligibility || '').toLowerCase() === 'true';
  const fullFlag =
    o.full === true || String(o.full || '').toLowerCase() === 'true';
  if (detailFull || elig || fullFlag) {
    return workNextWithEligibilityParams(pid, o);
  }
  return compactWorkNextParams(pid, o);
}

/** Full hydrate + fleet eligibility (not rank_only — INC-155654-01 / LIR-32). */
export function workNextWithEligibilityParams(pid, overrides = {}) {
  const home = defaultPlatformWorkGraphHome(pid, overrides.home);
  const base = {
    project_id: pid,
    detail: 'full',
    include_execution_eligibility: true,
    claim: false,
    repair: false,
    ...(home ? { home } : {}),
  };
  const o = { ...overrides };
  delete o.rank_only;
  return { ...base, ...o };
}

/**
 * HTTP budget: compact work_next uses defaultOperatorTimeoutMs (~130s).
 * detail=full + eligibility may need AGENTSTACK_MCP_HEAVY_TIMEOUT_MS (up to 420s on prod).
 */
export function workNextTimeoutHint(detail = 'compact') {
  return String(detail || 'compact').toLowerCase() === 'full' ? 'heavy' : 'default';
}

/** Shell block_until_ms hint for agents (full eligibility on large pid=1 graphs ~50s+). */
export function wgFullEligibilityBlockUntilMs() {
  return 480_000;
}

/**
 * Compact packet already evaluated eligibility and the next step is claim.
 * A second full poll would repeat the 8s eligibility cell.
 */
export function claimLadderNeedsFullPoll(packet) {
  const data = packet && packet.data && typeof packet.data === 'object' ? packet.data : packet;
  if (!data || typeof data !== 'object') return true;
  const diag = data.diagnostics && typeof data.diagnostics === 'object' ? data.diagnostics : {};
  const next = data.next_action || (data.next_work && data.next_work.action) || '';
  if (diag.eligibility_evaluated && String(next) === 'plan_claim') return false;
  return true;
}

/** Compact poll + optional full eligibility ladder (claim prep). */
export function wgClaimLadderSteps(pid, overrides = {}) {
  return [
    { id: 'wn_compact', action: 'agents.work_next', params: compactWorkNextParams(pid, overrides) },
    {
      id: 'wn_full',
      action: 'agents.work_next',
      params: workNextWithEligibilityParams(pid, overrides),
    },
  ];
}

/** Batch execute options — heavy full eligibility off sync cap (B10 / MCP_BATCH_CONTEXT CL-08). */
export function wgFullEligibilityExecuteOptions(overrides = {}) {
  return {
    async: true,
    ...operatorBatchOptions('wg-full-eligibility-async'),
    ...overrides,
  };
}

/** Params + hint for async full poll (pair with wgFullEligibilityExecuteOptions on execute). */
export function workNextFullEligibilityAsync(pid, overrides = {}) {
  return workNextWithEligibilityParams(pid, overrides);
}

/** Orphan panel on demand — not on every intake/wg-loop (backlog_summary covers counts). */
export function workNextWithOrphanExpandParams(pid, overrides = {}) {
  return {
    ...compactWorkNextParams(pid),
    expand: ['orphan_backlog_top3'],
    ...overrides,
  };
}

/** @param {number} pid */
export function wgPlanRevisionBatch(pid = 1) {
  return {
    context: { project_id: pid },
    options: operatorBatchOptions('mcp-op wg revision'),
    steps: [
      {
        id: 'revision',
        action: 'agents.graph_health',
        params: revisionOnlyGraphHealthParams(pid),
      },
    ],
  };
}

/**
 * plan_get + plan_claim in one HTTP batch — avoids CAS drift between separate wg-revision and claim.
 * Omit if_match_revision on claim params; server uses batch graph prefetch / plan_expected_revision.
 * Default: no work_next eligibility step (plan_claim loads graph + fleet on claim). Pass
 * hydrate_eligibility=true on wg-claim or opts.hydrateEligibility=true when rank head was rank_only.
 * @param {number} pid
 * @param {Record<string, unknown>} claimParams
 * @param {{ goal?: string, hydrateEligibility?: boolean }} [opts]
 */
export function wgClaimBatch(pid, claimParams, opts = {}) {
  const params = { ...claimParams, project_id: pid };
  const hydrateFlag = params._hydrateEligibility;
  delete params._hydrateEligibility;
  delete params.if_match_revision;
  const hydrateFirst =
    opts.hydrateEligibility === true || hydrateFlag === true;
  const steps = [
    {
      id: 'revision',
      action: 'agents.plan_get',
      params: revisionOnlyPlanGetParams(pid),
    },
  ];
  if (hydrateFirst) {
    steps.push({
      id: 'wn_eligibility',
      action: 'agents.work_next',
      params: workNextWithEligibilityParams(pid, opts.workNextOverrides),
      dependsOn: ['revision'],
    });
  }
  steps.push({
    id: 'claim',
    action: 'agents.plan_claim',
    params,
    dependsOn: hydrateFirst ? ['revision', 'wn_eligibility'] : ['revision'],
  });
  return {
    context: { project_id: pid },
    options: operatorBatchOptions(opts.goal || 'mcp-op wg-claim'),
    steps,
  };
}

/**
 * plan_get + plan_patch one batch — same CAS coalesce as wgClaimBatch.
 * @param {number} pid
 * @param {Record<string, unknown>} patchParams
 * @param {{ goal?: string, stepId?: string }} [opts]
 */
export function wgPlanPatchBatch(pid, patchParams, opts = {}) {
  const params = { ...patchParams, project_id: pid };
  delete params.if_match_revision;
  return {
    context: { project_id: pid },
    options: operatorBatchOptions(opts.goal || 'mcp-op wg-patch'),
    steps: [
      {
        id: 'revision',
        action: 'agents.graph_health',
        params: revisionOnlyGraphHealthParams(pid),
      },
      {
        id: opts.stepId || 'patch',
        action: 'agents.plan_patch',
        params,
        dependsOn: ['revision'],
      },
    ],
  };
}

/** One graph_health then chained plan_patch steps (batch CAS revision carry). */
export function wgPlanPatchOpsChunksBatch(pid, opsChunks, opts = {}) {
  const pinnedRev = opts.ifMatchRevision;
  const hasPinned =
    pinnedRev !== undefined && pinnedRev !== null && String(pinnedRev).trim() !== '';
  const steps = [];
  if (!hasPinned) {
    steps.push({
      id: 'revision',
      action: 'agents.graph_health',
      params: revisionOnlyGraphHealthParams(pid),
    });
  }
  opsChunks.forEach((ops, i) => {
    const dep = hasPinned ? (i === 0 ? null : `patch-${i - 1}`) : i === 0 ? 'revision' : `patch-${i - 1}`;
    const params = { project_id: pid, ops };
    if (hasPinned && i === 0) {
      params.if_match_revision = pinnedRev;
    }
    const row = {
      id: `patch-${i}`,
      action: 'agents.plan_patch',
      params,
    };
    if (dep) {
      row.dependsOn = [dep];
    }
    steps.push(row);
  });
  return {
    context: { project_id: pid },
    options: operatorBatchOptions(
      opts.operator_trace || opts.goal || 'mcp-op wg-patch-chunks',
    ),
    steps,
  };
}

/**
 * plan_get (compact) → work_next (compact) — correct prefetch order, separate timeouts.
 * @param {number} pid
 * @param {{ plan?: object, work_next?: object }} [overrides]
 */
export function wgLoopSteps(pid = 1, overrides = {}) {
  const planParams = compactPlanGetParams(pid, {
    limit: 8,
    include_execution_eligibility: false,
    ...(overrides.plan || {}),
  });
  return [
    {
      id: 'plan',
      action: 'agents.plan_get',
      params: planParams,
    },
    {
      id: 'wg',
      action: 'agents.work_next',
      params: compactWorkNextParams(pid, overrides.work_next || {}),
      dependsOn: ['plan'],
    },
  ];
}

export function wgLoopBatch(pid = 1, overrides = {}) {
  return {
    context: { project_id: pid },
    options: operatorBatchOptions('mcp-op wg loop'),
    steps: wgLoopSteps(pid, overrides),
  };
}

/** Heavy body read — explicit, not on every poll. */
/** Read-only cleanup inventory (byte-pressure graphs). */
export function wgCleanupPreviewBatch(pid = 1, overrides = {}) {
  return {
    context: { project_id: pid },
    options: operatorBatchOptions('mcp-op wg cleanup-preview'),
    steps: [
      {
        id: 'cleanup_preview',
        action: 'agents.plan_cleanup_preview',
        params: { project_id: pid, home: 'project', leaf_limit: 16, ...overrides },
      },
    ],
  };
}

/**
 * Preview (default) or apply archive batch — pass dry_run=false + if_match_revision for apply.
 * @param {number} pid
 * @param {object} [overrides]
 */
export function wgCleanupApplyBatch(pid = 1, overrides = {}) {
  const dryRun = overrides.dry_run !== false && overrides.dry_run !== 'false';
  const params = {
    project_id: pid,
    home: 'project',
    dry_run: dryRun,
    max_apply: 12,
    ...overrides,
  };
  if (!dryRun) {
    delete params.if_match_revision;
  }
  const goal = dryRun ? 'mcp-op wg cleanup-apply dry' : 'mcp-op wg cleanup-apply';
  const applyStep = {
    id: 'cleanup_apply',
    action: 'agents.plan_cleanup_apply',
    params,
  };
  if (dryRun) {
    return {
      context: { project_id: pid },
      options: operatorBatchOptions(goal),
      steps: [applyStep],
    };
  }
  return {
    context: { project_id: pid },
    options: operatorBatchOptions(goal),
    steps: [
      {
        id: 'revision',
        action: 'agents.plan_get',
        params: revisionOnlyPlanGetParams(pid),
      },
      { ...applyStep, dependsOn: ['revision'] },
    ],
  };
}

export function wgPlanBodyBatch(pid, nodeId, extra = {}) {
  return {
    context: { project_id: pid },
    options: operatorBatchOptions('mcp-op wg plan-body'),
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

/** Status rollup on a subtree without spill body IO (prefer over wg-body + max_depth>1). */
export function wgPlanSubtreeSliceBatch(pid, nodeId, extra = {}) {
  return {
    context: { project_id: pid },
    options: operatorBatchOptions('mcp-op wg-slice'),
    steps: [
      {
        id: 'slice',
        action: 'agents.plan_get',
        params: {
          project_id: pid,
          detail: 'compact',
          node_id: nodeId,
          ...extra,
          max_depth: extra.max_depth != null ? Number(extra.max_depth) : 1,
          spill_hydrate_cap:
            extra.spill_hydrate_cap != null ? Number(extra.spill_hydrate_cap) : 0,
        },
      },
    ],
  };
}