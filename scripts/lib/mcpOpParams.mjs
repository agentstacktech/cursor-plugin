/**
 * Shared CLI param coercion — bus, WG, generic run.
 */

import { coerceCliParamValue, parseKeyValueRestParams } from '../mcp-execute.mjs';
import { workNextParamsFromOperatorTail } from './mcpWgPresets.mjs';

/** Ecosystem-wide admin scans — context.project_id must not narrow the SQL target set. */
const ACTIONS_SKIP_DEFAULT_PROJECT_ID = new Set([
  'admin.database.integrity_8dna',
  'admin.database.repair_8dna_orphan_parent_refs',
  'admin.database.repair_8dna_missing_slices',
  'admin.database.schema_inventory',
  'admin.database.migration_flags',
  'admin.database.migrations_ledger',
  'projects.create_project',
  'projects.create_project_anonymous',
]);

export function normalizeStepParams(projectId, rawParams, action = '') {
  const params = { ...rawParams };
  for (const [k, v] of Object.entries(params)) {
    params[k] = coerceCliParamValue(v, k);
  }
  const hadExplicitPid =
    Object.prototype.hasOwnProperty.call(rawParams, 'project_id') &&
    rawParams.project_id != null &&
    rawParams.project_id !== '';
  const act = String(action || '').trim();
  if (
    !hadExplicitPid &&
    Number.isFinite(projectId) &&
    !ACTIONS_SKIP_DEFAULT_PROJECT_ID.has(act)
  ) {
    params.project_id = Number(projectId);
  }
  if (act === 'agents.work_next') {
    const pid = Number(params.project_id || projectId || 0) || 1;
    return workNextParamsFromOperatorTail(pid, params);
  }
  if (act === 'diagnostics.report_list') {
    const status = params.status;
    const hasStatus =
      status != null && status !== '' && String(status).trim() !== '';
    if (!hasStatus) {
      const inc = params.include_status;
      if (inc != null && String(inc).trim() !== '') {
        params.status = String(inc).trim();
      }
    }
  }
  return params;
}

/** @param {number} projectId @param {string[]} tail */
export function paramsFromTail(projectId, tail) {
  return normalizeStepParams(projectId, parseKeyValueRestParams(tail));
}

/**
 * Strip file/inline JSON flags from argv tail.
 * @param {string[]} tail
 * @param {Array<{ names: string[], assign: (ctx: object, value: string) => void, consumesNext?: boolean }>} specs
 */
export function peelArgvFlags(tail, specs) {
  const rest = [];
  const bag = {};
  for (let i = 0; i < tail.length; i += 1) {
    const t = tail[i];
    let matched = false;
    for (const spec of specs) {
      for (const name of spec.names) {
        if (t === name && spec.consumesNext !== false && tail[i + 1] != null) {
          spec.assign(bag, tail[++i]);
          matched = true;
          break;
        }
        const prefix = `${name}=`;
        if (t.startsWith(prefix)) {
          spec.assign(bag, t.slice(prefix.length));
          matched = true;
          break;
        }
      }
      if (matched) break;
    }
    if (!matched) rest.push(t);
  }
  return { rest, ...bag };
}