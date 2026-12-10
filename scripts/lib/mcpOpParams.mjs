/**
 * Shared CLI param coercion — bus, WG, generic run.
 */

import { coerceCliParamValue, parseKeyValueRestParams } from '../mcp-execute.mjs';

export function normalizeStepParams(projectId, rawParams) {
  const params = { ...rawParams };
  for (const [k, v] of Object.entries(params)) {
    params[k] = coerceCliParamValue(v, k);
  }
  const hadExplicitPid =
    Object.prototype.hasOwnProperty.call(rawParams, 'project_id') &&
    rawParams.project_id != null &&
    rawParams.project_id !== '';
  if (!hadExplicitPid && Number.isFinite(projectId)) {
    params.project_id = Number(projectId);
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