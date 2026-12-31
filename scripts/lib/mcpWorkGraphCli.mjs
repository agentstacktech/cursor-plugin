/**
 * Work Graph CLI — ops files, node_id lists (revision via mcpOpStepData / mcpWgRun).
 */

import { readFile } from 'node:fs/promises';
import { peelArgvFlags, paramsFromTail } from './mcpOpParams.mjs';
import { planRevisionFromExecute } from './mcpOpStepData.mjs';

const OPS_FLAGS = [
  { names: ['--ops-file'], assign: (b, v) => { b.opsFile = v; } },
  { names: ['--ops'], assign: (b, v) => { b.opsInline = v; } },
];

export { planRevisionFromExecute as revisionFromPlanGetResponse };

export function peelPlanPatchFlags(tail) {
  const peeled = peelArgvFlags(tail, OPS_FLAGS);
  const { rest, opsFile, opsInline } = peeled;
  return { rest, opsFile, opsInline };
}

export async function loadPlanPatchOps({ opsFile, opsInline }) {
  let raw;
  if (opsFile) {
    raw = JSON.parse(await readFile(opsFile, 'utf8'));
  } else if (opsInline) {
    raw = JSON.parse(opsInline);
  } else {
    return undefined;
  }
  if (Array.isArray(raw)) return raw;
  if (raw && Array.isArray(raw.ops)) return raw.ops;
  throw new Error('plan patch ops must be a JSON array or { "ops": [...] }');
}

/** Platform pid=1 orchestrator graph lives on ``home=project`` (not ``project_self``). */
export function defaultPlatformWorkGraphHome(projectId, explicitHome) {
  if (explicitHome !== undefined && explicitHome !== null && String(explicitHome).trim()) {
    return String(explicitHome).trim();
  }
  return Number(projectId) === 1 ? 'project' : explicitHome;
}

export function parseNodeIdsParam(params) {
  const raw = params.node_ids;
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === 'string' && raw.includes(',')) {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) return [raw.trim()];
  return null;
}

export async function planPatchParamsFromTail(projectId, tail) {
  const { rest, opsFile, opsInline } = peelPlanPatchFlags(tail);
  const params = paramsFromTail(projectId, rest);
  params.home = defaultPlatformWorkGraphHome(projectId, params.home);
  const ops = await loadPlanPatchOps({ opsFile, opsInline });
  if (ops) params.ops = ops;
  return params;
}

export function planClaimParamsFromTail(projectId, tail) {
  const params = paramsFromTail(projectId, tail);
  const ids = parseNodeIdsParam(params);
  if (ids) params.node_ids = ids;
  const he = params.hydrate_eligibility ?? params.hydrateEligibility;
  if (he === 'false' || he === false || he === '0') {
    params._hydrateEligibility = false;
  }
  if (he === 'true' || he === true || he === '1') {
    params._hydrateEligibility = true;
  }
  delete params.hydrate_eligibility;
  delete params.hydrateEligibility;
  params.home = defaultPlatformWorkGraphHome(projectId, params.home);
  return params;
}

/**
 * Mirror shared/work_graph/plan_ops_closure.build_operator_complete_ops (SoT — keep in sync).
 */
/** WG report mirror leaves (`rpt-rpt_*`). */
export function isReportPlanWgNodeId(nodeId) {
  const nid = String(nodeId || '').trim();
  if (!nid) return false;
  if (nid.startsWith('rpt-rpt_')) return true;
  return nid.startsWith('rpt-') && nid.includes('rpt_');
}

/** Close absent/tombstone report WG leaves without in_progress claim (parity plan_ops_closure). */
export function buildReportAbsentWgCloseOps(nodeId, evidence, { fromStatus = 'pending' } = {}) {
  const nid = String(nodeId || '').trim();
  if (!nid) throw new Error('node_id required');
  const note = String(evidence || '').trim() || 'report_wg_reconcile';
  const cur = String(fromStatus || 'pending').trim().toLowerCase();
  if (cur === 'completed' || cur === 'cancelled') {
    return note
      ? [{ op: 'set_meta', id: nid, key: 'gate_evidence', value: note }]
      : [];
  }
  if (cur === 'ready') {
    return buildOperatorCompleteOps(nid, evidence, { fromStatus: 'ready' });
  }
  return [
    {
      op: 'set',
      id: nid,
      decomposition_status: 'not_needed',
      planning_state: 'none',
    },
    { op: 'set_meta', id: nid, key: 'completion_waived', value: true },
    { op: 'set_meta', id: nid, key: 'gates_passed', value: true },
    { op: 'set_meta', id: nid, key: 'gate_evidence', value: note },
    { op: 'set', id: nid, status: 'completed', completion_note: note },
  ];
}

/** Meta-only closure when report node is already terminal (no status transitions). */
export function buildOperatorGatesOnlyOps(nodeId, evidence) {
  const nid = String(nodeId || '').trim();
  if (!nid) throw new Error('node_id required');
  const note = String(evidence || '').trim();
  return [
    { op: 'set_meta', id: nid, key: 'gates_passed', value: true },
    { op: 'set_meta', id: nid, key: 'gate_evidence', value: note },
  ];
}

export function buildOperatorCompleteOps(nodeId, evidence, { fromStatus = 'ready' } = {}) {
  const nid = String(nodeId || '').trim();
  if (!nid) throw new Error('node_id required');
  const note = String(evidence || '').trim();
  const ops = [];
  const cur = String(fromStatus || 'ready').trim().toLowerCase();
  if (cur === 'completed' || cur === 'cancelled') {
    if (note) {
      ops.push({ op: 'set_meta', id: nid, key: 'gate_evidence', value: note });
    }
    return ops;
  }
  if (cur === 'waiting_external') {
    ops.push({ op: 'set', id: nid, status: 'ready' });
  }
  const afterWarmup = cur === 'waiting_external' ? 'ready' : cur;
  if (
    afterWarmup === 'ready' ||
    afterWarmup === 'pending' ||
    afterWarmup === 'blocked'
  ) {
    ops.push({ op: 'set', id: nid, status: 'in_progress' });
  }
  const gateFrom = afterWarmup;
  if (gateFrom !== 'verifying' && gateFrom !== 'completed') {
    ops.push(
      { op: 'set_meta', id: nid, key: 'gates_passed', value: true },
      { op: 'set_meta', id: nid, key: 'gate_evidence', value: note },
      { op: 'set', id: nid, status: 'verifying' },
    );
  } else if (gateFrom === 'verifying') {
    ops.push(
      { op: 'set_meta', id: nid, key: 'gates_passed', value: true },
      { op: 'set_meta', id: nid, key: 'gate_evidence', value: note },
    );
  }
  ops.push({
    op: 'set',
    id: nid,
    status: 'completed',
    completion_note: note,
  });
  return ops;
}

export async function planOperatorCloseParamsFromTail(projectId, tail, { prefetchStatus = false } = {}) {
  const params = paramsFromTail(projectId, tail);
  const nodeId = params.node_id;
  const evidence = params.evidence ?? params.completion_note ?? params.gate_evidence;
  if (!nodeId || !evidence) {
    throw Object.assign(new Error('node_id= and evidence= required'), { code: 'EARGS' });
  }
  let fromStatus = params.from_status ?? params.status;
  // Caller-supplied from_status: skip node slice prefetch (resolvePlanPatchBatch still CAS revision).
  const skipStatusPrefetch = Boolean(fromStatus);
  if (prefetchStatus && !skipStatusPrefetch) {
    try {
      const { prefetchOperatorCloseContext } = await import('./mcpWgRun.mjs');
      const ctx = await prefetchOperatorCloseContext(projectId, String(nodeId));
      const live = ctx.status;
      if (
        fromStatus &&
        live &&
        String(fromStatus).trim().toLowerCase() !== String(live).trim().toLowerCase()
      ) {
        fromStatus = live;
      } else if (!fromStatus) {
        fromStatus = live;
      }
      if (params.if_match_revision === undefined && ctx.revision !== undefined) {
        params.if_match_revision = ctx.revision;
      }
    } catch {
      /* revision CAS still comes from wgPlanPatchBatch revision step */
    }
  }
  fromStatus = fromStatus ?? 'ready';
  const healStuck =
    params.heal_stuck === true ||
    params.heal_stuck === 'true' ||
    params.heal_stuck === '1' ||
    params.heal_verify === true ||
    params.heal_verify === 'true';
  const terminal = ['completed', 'cancelled'].includes(String(fromStatus).toLowerCase());
  let ops = terminal
    ? buildOperatorGatesOnlyOps(nodeId, evidence)
    : isReportPlanWgNodeId(nodeId)
      ? buildReportAbsentWgCloseOps(nodeId, evidence, { fromStatus })
      : buildOperatorCompleteOps(nodeId, evidence, { fromStatus });
  if (healStuck && !terminal) {
    ops = [...buildOperatorStuckVerifyHealOps(nodeId, { toStatus: fromStatus }), ...ops];
  }
  return {
    ...params,
    ops,
  };
}

/** Mirror agents.plan_patch _PLAN_PATCH_MAX_OPS (ready→completed ≈5 ops per node). */
export const PLAN_PATCH_MAX_OPS = 50;
const OPS_PER_OPERATOR_CLOSE_READY = 5;

export function chunkNodeIdsForOperatorClose(ids, maxOps = PLAN_PATCH_MAX_OPS - 2) {
  const per = Math.max(1, Math.floor(maxOps / OPS_PER_OPERATOR_CLOSE_READY));
  const chunks = [];
  for (let i = 0; i < ids.length; i += per) {
    chunks.push(ids.slice(i, i + per));
  }
  return chunks;
}

/** Clear verify/planning gates that block operator_complete (e.g. relaunch-messenger). */
export function buildOperatorStuckVerifyHealOps(nodeId, { toStatus = 'ready' } = {}) {
  const nid = String(nodeId || '').trim();
  if (!nid) throw new Error('node_id required');
  const ops = [
    { op: 'set', id: nid, planning_state: 'none' },
    { op: 'set', id: nid, decomposition_status: 'not_needed' },
  ];
  if (toStatus) {
    ops.push({ op: 'set', id: nid, status: String(toStatus) });
  }
  return ops;
}

export function buildArchiveOpsForChildIds(ids) {
  const ops = [];
  for (const raw of ids || []) {
    const id = String(raw || '').trim();
    if (id) ops.push({ op: 'archive', id });
  }
  return ops;
}

export function buildOperatorCloseOpsForIds(ids, evidence, { fromStatus = 'ready' } = {}) {
  const terminal = ['completed', 'cancelled'].includes(String(fromStatus).toLowerCase());
  const ops = [];
  for (const nodeId of ids) {
    const chunk = terminal
      ? buildOperatorGatesOnlyOps(nodeId, evidence)
      : isReportPlanWgNodeId(nodeId)
        ? buildReportAbsentWgCloseOps(nodeId, evidence, { fromStatus })
        : buildOperatorCompleteOps(nodeId, evidence, { fromStatus });
    ops.push(...chunk);
  }
  return ops;
}

/** Coalesce many operator completes into one plan_patch when ops ≤ limit. */
export async function planOperatorCloseManyParamsFromTail(projectId, tail) {
  const params = paramsFromTail(projectId, tail);
  const ids = parseNodeIdsParam(params);
  const evidence = params.evidence ?? params.completion_note ?? params.gate_evidence;
  if (!ids?.length || !evidence) {
    throw Object.assign(new Error('node_ids= (comma list) and evidence= required'), { code: 'EARGS' });
  }
  const fromStatus = params.from_status ?? params.status ?? 'ready';
  const ops = buildOperatorCloseOpsForIds(ids, evidence, { fromStatus });
  return { ...params, ops };
}