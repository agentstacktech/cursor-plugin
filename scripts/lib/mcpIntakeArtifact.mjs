/**
 * VPS bus_intake_latest.json merged_actionable parity.
 * @see deploy/vps/scripts/_bus_intake_batch.py assemble_bus_intake_snapshot
 */
import { stepResultData } from './mcpCompactSummary.mjs';
import {
  planRevisionFromIntakeResponse,
  responseSteps,
} from './mcpIntakePhased.mjs';

function revisionFromStep(step) {
  if (!step) return { plan_revision: null, graph_revision: null };
  const data = stepResultData(step);
  const payload = data?.data ?? data;
  const rev = Number(payload?.plan_revision ?? payload?.graph_revision ?? payload?.revision ?? 0);
  const n = Number.isFinite(rev) && rev >= 0 ? rev : null;
  return { plan_revision: n, graph_revision: n };
}

function orphanCountFromWorkNext(view) {
  const steps = responseSteps(view);
  const wn = steps.find((s) => s?.action === 'agents.work_next');
  if (!wn) return null;
  const data = stepResultData(wn);
  const payload = data?.data ?? data;
  const panel = payload?.orphan_backlog_panel;
  if (panel && Number.isFinite(Number(panel.orphan_count))) {
    return Number(panel.orphan_count);
  }
  const limits = payload?.graph_limits;
  return null;
}

function backlogFromView(view) {
  const steps = responseSteps(view);
  const step = steps.find((s) => s?.action === 'diagnostics.reports.backlog_summary');
  if (!step) {
    const wnOrphans = orphanCountFromWorkNext(view);
    return {
      orphan_count: wnOrphans ?? 0,
      top: [],
      suggested_ids: [],
      orphan_count_source: wnOrphans != null ? 'work_next_panel' : 'missing',
    };
  }
  const data = stepResultData(step);
  const payload = data?.data ?? data;
  const orphanReports = payload?.orphan_reports || [];
  const orphanCount = Number(payload?.orphan_count || 0);
  const suggestedIds = [];
  const top = [];
  for (const row of orphanReports.slice(0, 20)) {
    const rid = String(row?.report_id || '').trim();
    if (!rid) continue;
    suggestedIds.push(rid);
    if (top.length < 10) top.push(rid);
  }
  let orphanCountFinal = orphanCount;
  const wnOrphans = orphanCountFromWorkNext(view);
  if (wnOrphans != null && wnOrphans > orphanCountFinal) {
    orphanCountFinal = wnOrphans;
  }
  return {
    orphan_count: orphanCountFinal,
    top,
    suggested_ids: suggestedIds,
    orphan_count_source: 'backlog_summary',
    orphan_count_work_next: wnOrphans,
  };
}

function pendingInboxFromView(view) {
  const steps = responseSteps(view);
  const inboxStep = steps.find(
    (s) =>
      s?.action === 'bots.bus.inbox_operator_intake' ||
      String(s?.action || '').startsWith('bots.bus.inbox'),
  );
  if (!inboxStep) return [];
  const data = stepResultData(inboxStep);
  const previews = data?.previews || data?.messages || data?.pending || [];
  return Array.isArray(previews) ? previews : [];
}

/**
 * @param {object} view merged intake execute view
 * @param {number} projectId
 */
export function buildIntakeArtifactFields(view, projectId) {
  const steps = responseSteps(view);
  const planRevN = planRevisionFromIntakeResponse({ ok: true, steps });
  const planStep = steps.find((s) => s?.action === 'agents.plan_get');
  const planOnlyRev = revisionFromStep(planStep);
  const wgStep = steps.find((s) => s?.action === 'agents.work_next');
  const wgRev = revisionFromStep(wgStep);
  const planRev = {
    plan_revision: planRevN > 0 ? planRevN : null,
    graph_revision: planRevN > 0 ? planRevN : null,
  };
  const planRevisionAtIntake =
    planOnlyRev.plan_revision ?? planOnlyRev.graph_revision ?? planRev.plan_revision;
  const backlog = backlogFromView(view);
  const prefer = backlog.orphan_count > 0 ? 'orphan_ingest' : 'work_next';
  const pending = pendingInboxFromView(view);
  return {
    project_id: projectId,
    plan_revision: wgRev.plan_revision ?? planRev.plan_revision,
    graph_revision: wgRev.graph_revision ?? planRev.graph_revision,
    plan_revision_at_intake: planRevisionAtIntake,
    orphan_backlog: {
      orphan_count: backlog.orphan_count,
      top: backlog.top,
      orphan_count_source: backlog.orphan_count_source,
      ...(backlog.orphan_count_work_next != null
        ? { orphan_count_work_next: backlog.orphan_count_work_next }
        : {}),
    },
    merged_actionable: {
      prefer,
      report_ids: backlog.suggested_ids,
      suggested_report_ids: backlog.suggested_ids,
      pending_inbox_handles: pending
        .map((p) => (typeof p === 'object' ? p.handle : null))
        .filter(Boolean),
    },
    pending_inbox: pending,
  };
}