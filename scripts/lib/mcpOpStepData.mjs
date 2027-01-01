/**
 * Normalize execute step / envelope payloads for operator CLI.
 * Algorithm aligned with @agentstack/sdk batchStepData + parseMcpExecuteUiOutcome.
 */

import { stepResultData } from './mcpCompactSummary.mjs';
import { responseSteps } from './mcpIntakePhased.mjs';

/** Writable graph revision for plan_patch CAS (prefer graph_health fields). */
export function graphRevisionFromData(data) {
  if (!data || typeof data !== 'object') return undefined;
  const row = data;
  const candidates = [
    row.graph_revision,
    row.revision,
    row.plan_graph?.revision,
    row.graph_health?.revision,
    row.graph_health?.graph_revision,
  ];
  for (const rev of candidates) {
    if (rev === undefined || rev === null) continue;
    const n = Number(rev);
    return Number.isFinite(n) ? n : rev;
  }
  return undefined;
}

/** @param {unknown} data plan_get payload */
export function planRevisionFromData(data) {
  const fromGraph = graphRevisionFromData(data);
  if (fromGraph !== undefined) return fromGraph;
  if (!data || typeof data !== 'object') return undefined;
  const row = data;
  const candidates = [
    row.revision,
    row.task_list?.revision,
    row.summary?.revision,
    row.shape?.revision,
  ];
  for (const rev of candidates) {
    if (rev === undefined || rev === null) continue;
    const n = Number(rev);
    return Number.isFinite(n) ? n : rev;
  }
  return undefined;
}

/** Single-step or multi-step execute envelope. */
/**
 * Read WG node status from a plan_get slice (node_id + max_depth).
 * @param {unknown} data
 * @param {string} nodeId
 */
export function nodeStatusFromPlanGetData(data, nodeId) {
  if (!data || typeof data !== 'object' || !nodeId) return undefined;
  const nid = String(nodeId).trim();
  const row = data;
  const metricsNode = row.metrics?.focus_node ?? row.metrics?.node;
  if (metricsNode && String(metricsNode.id || metricsNode.node_id || '') === nid) {
    const st = metricsNode.status;
    if (st) return String(st);
  }
  const nodes = row.nodes;
  if (nodes && typeof nodes === 'object' && !Array.isArray(nodes)) {
    const hit = nodes[nid] ?? nodes[nid.replace(/^rpt-/, '')];
    if (hit?.status) return String(hit.status);
  }
  if (Array.isArray(row.cards)) {
    const card = row.cards.find((c) => String(c?.id || c?.node_id || '') === nid);
    if (card?.status) return String(card.status);
  }
  if (Array.isArray(row.items)) {
    const item = row.items.find((c) => String(c?.id || c?.node_id || '') === nid);
    if (item?.status) return String(item.status);
  }
  const tasks = row.task_list?.tasks;
  if (Array.isArray(tasks)) {
    const task = tasks.find((c) => String(c?.id || c?.node_id || '') === nid);
    if (task?.status) return String(task.status);
  }
  const shapeNodes = row.shape?.nodes;
  if (shapeNodes && typeof shapeNodes === 'object' && shapeNodes[nid]?.status) {
    return String(shapeNodes[nid].status);
  }
  return undefined;
}

/** Writable leaf revision from plan_patch conflict payload (not contour summary). */
export function planPatchConflictCurrentRevision(executeResponse) {
  const steps = responseSteps(executeResponse);
  for (const step of steps) {
    if (step?.action !== 'agents.plan_patch') continue;
    const data = stepResultData(step);
    const cur = data?.current_revision ?? data?.recovery?.params?.if_match_revision;
    const n = Number(cur);
    if (Number.isFinite(n) && n > 0) return n;
  }
  const root = executeResponse?.data ?? executeResponse;
  const rec = root?.recovery?.params?.if_match_revision;
  const n = Number(rec);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function planRevisionFromExecute(executeResponse) {
  const steps = responseSteps(executeResponse);
  for (const step of steps) {
    if (step?.status !== 'success') continue;
    if (step?.action === 'agents.graph_health' || step?.action === 'agents.graph_health_meta') {
      const rev = graphRevisionFromData(stepResultData(step));
      if (rev !== undefined) return rev;
      continue;
    }
    if (step?.action !== 'agents.plan_get') continue;
    const rev = planRevisionFromData(stepResultData(step));
    if (rev !== undefined) return rev;
  }
  const collapsed = executeResponse?.data;
  if (collapsed && typeof collapsed === 'object' && !Array.isArray(collapsed.steps)) {
    return planRevisionFromData(collapsed);
  }
  return undefined;
}