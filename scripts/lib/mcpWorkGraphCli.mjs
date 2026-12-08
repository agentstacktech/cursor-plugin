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
  const ops = await loadPlanPatchOps({ opsFile, opsInline });
  if (ops) params.ops = ops;
  return params;
}

export function planClaimParamsFromTail(projectId, tail) {
  const params = paramsFromTail(projectId, tail);
  const ids = parseNodeIdsParam(params);
  if (ids) params.node_ids = ids;
  return params;
}

/**
 * Mirror shared/work_graph/plan_ops_closure.build_operator_complete_ops (SoT — keep in sync).
 */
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
  if (cur === 'ready' || cur === 'pending' || cur === 'blocked') {
    ops.push({ op: 'set', id: nid, status: 'in_progress' });
  }
  if (cur !== 'verifying' && cur !== 'completed') {
    ops.push(
      { op: 'set_meta', id: nid, key: 'gates_passed', value: true },
      { op: 'set_meta', id: nid, key: 'gate_evidence', value: note },
      { op: 'set', id: nid, status: 'verifying' },
    );
  } else if (cur === 'verifying') {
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
  if (!fromStatus && prefetchStatus) {
    const { prefetchOperatorCloseContext } = await import('./mcpWgRun.mjs');
    const ctx = await prefetchOperatorCloseContext(projectId, String(nodeId));
    fromStatus = ctx.status;
    if (params.if_match_revision === undefined && ctx.revision !== undefined) {
      params.if_match_revision = ctx.revision;
    }
  }
  fromStatus = fromStatus ?? 'ready';
  const terminal = ['completed', 'cancelled'].includes(String(fromStatus).toLowerCase());
  const ops = terminal
    ? buildOperatorGatesOnlyOps(nodeId, evidence)
    : buildOperatorCompleteOps(nodeId, evidence, { fromStatus });
  return {
    ...params,
    ops,
  };
}