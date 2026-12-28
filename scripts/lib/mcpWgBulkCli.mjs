/**
 * Bulk Work Graph patches without hand-authored deploy/logs/*.json batches.
 */

import { readFile } from 'node:fs/promises';
import { paramsFromTail, peelArgvFlags } from './mcpOpParams.mjs';
import { parseNodeIdsParam } from './mcpWorkGraphCli.mjs';
import { runSingleBatch, singleActionBatch } from './mcpOpBatch.mjs';

const IDS_FILE_FLAGS = [
  { names: ['--ids-file'], assign: (b, v) => { b.idsFile = v; } },
];

/** Parity with agents.plan_patch ``_PLAN_PATCH_MAX_OPS`` (tools_agents.py). */
export const PLAN_PATCH_MAX_OPS = 50;

export function chunkPlanPatchOps(ops, max = PLAN_PATCH_MAX_OPS) {
  if (!Array.isArray(ops) || ops.length <= max) return [ops];
  const chunks = [];
  for (let i = 0; i < ops.length; i += max) chunks.push(ops.slice(i, i + max));
  return chunks;
}

export function buildBulkSetStatusOps(nodeIds, status, { gateEvidence } = {}) {
  const st = String(status || '').trim();
  if (!st) throw new Error('status required');
  const ops = [];
  for (const rawId of nodeIds || []) {
    const id = String(rawId || '').trim();
    if (!id) continue;
    if (st === 'completed') {
      ops.push({ op: 'set_meta', id, key: 'gates_passed', value: true });
    }
    if (gateEvidence) {
      ops.push({
        op: 'set_meta',
        id,
        key: 'gate_evidence',
        value: String(gateEvidence),
      });
    }
    ops.push({ op: 'set', id, status: st });
  }
  if (!ops.length) throw Object.assign(new Error('no node ids'), { code: 'EARGS' });
  return ops;
}

async function loadIdsFile(path) {
  const text = await readFile(path, 'utf8');
  return text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function peelWgBulkFlags(tail) {
  return peelArgvFlags(tail, IDS_FILE_FLAGS);
}

export async function resolveNodeIdsForBulkPatch(projectId, tail) {
  const { rest, idsFile } = peelWgBulkFlags(tail);
  const params = paramsFromTail(projectId, rest);
  if (idsFile) {
    const fromFile = await loadIdsFile(idsFile);
    return { params, nodeIds: fromFile };
  }
  const fromParam = parseNodeIdsParam(params);
  if (fromParam?.length) return { params, nodeIds: fromParam };
  return { params, nodeIds: null };
}

export async function fetchPlanNodeIdsByStatus(projectId, status, { limit = 100 } = {}) {
  const batch = singleActionBatch(
    'agents.plan_get',
    {
      project_id: Number(projectId),
      status: String(status),
      detail: 'cards',
      limit: Number(limit),
    },
    projectId,
    'mcp-op wg bulk prefetch',
  );
  const { raw } = await runSingleBatch(batch);
  const data =
    raw?.steps?.[0]?.result?.data ??
    raw?.data ??
    raw?.result?.data ??
    {};
  const tasks = data?.task_list?.tasks;
  if (!Array.isArray(tasks)) return [];
  return tasks.map((t) => String(t?.id || '').trim()).filter(Boolean);
}

export async function wgSetStatusParamsFromTail(projectId, tail) {
  const { params, nodeIds } = await resolveNodeIdsForBulkPatch(projectId, tail);
  const status = params.status;
  if (!status) {
    throw Object.assign(new Error('status= required (e.g. pending)'), { code: 'EARGS' });
  }
  if (!nodeIds?.length) {
    throw Object.assign(
      new Error('node_ids=id1,id2 or --ids-file path (one id per line)'),
      { code: 'EARGS' },
    );
  }
  const gateEvidence =
    params.gate_evidence ?? params.evidence ?? params.unblock_note ?? '';
  return {
    ...params,
    ops: buildBulkSetStatusOps(nodeIds, status, {
      gateEvidence: gateEvidence || undefined,
    }),
  };
}

export async function wgUnblockParamsFromTail(projectId, tail) {
  const params = paramsFromTail(projectId, tail);
  const gateEvidence =
    params.gate_evidence ??
    params.evidence ??
    params.unblock_note ??
    'operator-unblock';
  const nodeIds = await fetchPlanNodeIdsByStatus(projectId, 'blocked');
  if (!nodeIds.length) {
    throw Object.assign(new Error('no blocked nodes in plan graph'), { code: 'EEMPTY' });
  }
  return {
    ...params,
    ops: buildBulkSetStatusOps(nodeIds, params.status || 'pending', { gateEvidence }),
    _unblocked_count: nodeIds.length,
    _unblocked_ids: nodeIds,
  };
}