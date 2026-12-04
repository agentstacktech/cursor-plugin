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