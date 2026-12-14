/**
 * VPS bus_intake_latest.json merged_actionable parity.
 * @see deploy/vps/scripts/_bus_intake_batch.py assemble_bus_intake_snapshot
 */
import { compactExecuteSummary, stepResultData } from './mcpCompactSummary.mjs';
import { pickHoistedBacklogFields } from './mcpWireHoistKeys.mjs';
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
  const envelopeHoist = pickHoistedBacklogFields(
    view,
    view?.tail_execute,
    view?.execute,
  );
  const step = steps.find((s) => s?.action === 'diagnostics.reports.backlog_summary');
  const reportsStepHoists = step ? pickHoistedBacklogFields(step, step?.result) : {};
  if (
    step &&
    reportsStepHoists.orphan_count !== undefined &&
    reportsStepHoists.orphan_count !== null
  ) {
    return {
      orphan_count: Number(reportsStepHoists.orphan_count),
      orphan_ingestable_count:
        reportsStepHoists.orphan_ingestable_count !== undefined
          ? Number(reportsStepHoists.orphan_ingestable_count)
          : null,
      top: [],
      suggested_ids: [],
      ingestable_ids: [],
      orphan_count_source: 'backlog_summary',
      open_count: reportsStepHoists.open_count,
    };
  }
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
  let payload = data?.data ?? data;
  if (!payload || typeof payload !== 'object') {
    payload = {
      ...envelopeHoist,
      ...pickHoistedBacklogFields(step?.result, step, data, view),
    };
  } else {
    payload = {
      ...envelopeHoist,
      ...payload,
      ...pickHoistedBacklogFields(step?.result, step, view, payload),
    };
  }
  if (
    payload?.orphan_count === undefined &&
    !Array.isArray(payload?.orphan_reports)
  ) {
    for (const altStep of steps) {
      if (altStep === step) continue;
      const alt = stepResultData(altStep);
      const inner = alt?.data ?? alt;
      if (
        inner &&
        typeof inner === 'object' &&
        (inner.orphan_count !== undefined || Array.isArray(inner.orphan_reports))
      ) {
        payload = {
          ...pickHoistedBacklogFields(altStep, view, inner),
          ...inner,
        };
        break;
      }
    }
  }
  const orphanReports = payload?.orphan_reports || [];
  const rawOrphan = payload?.orphan_count;
  const orphanCountKnown =
    rawOrphan !== undefined && rawOrphan !== null && Number.isFinite(Number(rawOrphan));
  const orphanCount = orphanCountKnown ? Number(rawOrphan) : 0;
  const suggestedIds = [];
  const ingestableIds = [];
  const top = [];
  for (const row of orphanReports.slice(0, 20)) {
    const rid = String(row?.report_id || '').trim();
    if (!rid) continue;
    const sev = String(row?.severity || '').trim().toLowerCase();
    const isIngestable = sev !== 's3';
    if (isIngestable) ingestableIds.push(rid);
    suggestedIds.push(rid);
    if (top.length < 10) top.push(rid);
  }
  const hoistedIngestable = Number(payload?.orphan_ingestable_count);
  let orphanIngestable = Number.isFinite(hoistedIngestable)
    ? hoistedIngestable
    : orphanReports.length > 0
      ? ingestableIds.length
      : null;
  let orphanCountFinal = orphanCount;
  const wnOrphans = orphanCountFromWorkNext(view);
  let countSource =
    orphanCountKnown || payload?.open_count !== undefined
      ? 'backlog_summary'
      : Object.keys(payload).length > 0 && (payload?.open_count !== undefined || top.length > 0)
        ? 'backlog_summary_partial'
        : 'missing';
  const manifestOrphans = Number(payload?.manifest_orphan_count);
  if (
    orphanCount === 0 &&
    Number.isFinite(manifestOrphans) &&
    manifestOrphans > 0
  ) {
    orphanCountFinal = manifestOrphans;
    countSource = 'manifest_orphan_supplement';
    const manifestIngestable = Number(payload?.orphan_ingestable_manifest_count);
    if (Number.isFinite(manifestIngestable)) {
      orphanIngestable = manifestIngestable;
    }
  }
  const hoistedSource = String(payload?.orphan_count_source || '').trim();
  if (hoistedSource) {
    countSource = hoistedSource;
  }
  return {
    orphan_count: orphanCountKnown ? orphanCountFinal : null,
    orphan_ingestable_count: orphanIngestable,
    top,
    suggested_ids: suggestedIds,
    ingestable_ids: ingestableIds,
    orphan_count_source: countSource,
    orphan_count_work_next: wnOrphans,
    projection_stale: payload?.projection_stale,
    open_count: payload?.open_count,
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
  const wgData = wgStep ? stepResultData(wgStep) : null;
  const claimRequiresFullHydrate = wgData?.operator_claim_requires_full_hydrate === true;
  const wgRev = revisionFromStep(wgStep);
  const planRev = {
    plan_revision: planRevN > 0 ? planRevN : null,
    graph_revision: planRevN > 0 ? planRevN : null,
  };
  const planRevisionAtIntake =
    planOnlyRev.plan_revision ?? planOnlyRev.graph_revision ?? planRev.plan_revision;
  const backlog = backlogFromView(view);
  const orphanN = backlog.orphan_count;
  const ingestableN = backlog.orphan_ingestable_count;
  const prefer =
    orphanN != null &&
    orphanN > 0 &&
    ingestableN != null &&
    Number(ingestableN) > 0
      ? 'orphan_ingest'
      : backlog.orphan_count_source === 'missing'
        ? 'backlog_summary_refresh'
        : 'work_next';
  const pending = pendingInboxFromView(view);
  const actionIds =
    ingestableN != null &&
    Number(ingestableN) > 0 &&
    backlog.ingestable_ids?.length
      ? backlog.ingestable_ids
      : ingestableN === 0 && orphanN != null && Number(orphanN) > 0
        ? []
        : backlog.suggested_ids;
  return {
    project_id: projectId,
    plan_revision: wgRev.plan_revision ?? planRev.plan_revision,
    graph_revision: wgRev.graph_revision ?? planRev.graph_revision,
    plan_revision_at_intake: planRevisionAtIntake,
    orphan_backlog: {
      orphan_count: backlog.orphan_count,
      orphan_ingestable_count: backlog.orphan_ingestable_count ?? null,
      top: backlog.top,
      orphan_count_source: backlog.orphan_count_source,
      ...(backlog.orphan_count_work_next != null
        ? { orphan_count_work_next: backlog.orphan_count_work_next }
        : {}),
    },
    merged_actionable: {
      prefer,
      report_ids: actionIds,
      suggested_report_ids: actionIds,
      ...(claimRequiresFullHydrate
        ? {
            operator_claim_requires_full_hydrate: true,
            before_claim: 'npm run mcp:op -- work-next',
          }
        : {}),
      pending_inbox_handles: pending
        .map((p) => (typeof p === 'object' ? p.handle : null))
        .filter(Boolean),
    },
    pending_inbox: pending,
  };
}

/** True when intake wire omitted backlog counts (compact batch before server hoists ship). */
export function intakeBacklogMetricsMissing(view) {
  const steps = responseSteps(view);
  const reportsStep = steps.find(
    (s) => s?.action === 'diagnostics.reports.backlog_summary',
  );
  if (reportsStep && pickHoistedBacklogFields(reportsStep).orphan_count !== undefined) {
    return false;
  }
  const wnOrphans = orphanCountFromWorkNext(view);
  if (wnOrphans != null) {
    const reportsFailed =
      reportsStep &&
      String(reportsStep.status || '').toLowerCase() !== 'success';
    const reportsThin =
      reportsStep &&
      pickHoistedBacklogFields(reportsStep).orphan_count === undefined;
    if (!reportsStep || reportsFailed || reportsThin) {
      return false;
    }
  }
  const b = backlogFromView(view);
  if (b.orphan_count_source === 'missing') return true;
  if (b.projection_stale === true) return true;
  // Empty compact shell ({ ok, data: {} }) must not masquerade as zero orphans.
  if (b.orphan_count === null && (b.open_count === undefined || b.open_count === null)) {
    return true;
  }
  return false;
}

/** Pull metrics from a repair execute (step body, hoists, or collapsed summary). */
export function extractBacklogMetricsFromExecute(view) {
  const steps = responseSteps(view);
  const step = steps.find((s) => s?.action === 'diagnostics.reports.backlog_summary');
  if (!step) return null;
  const data = stepResultData(step);
  if (data && data.orphan_count !== undefined && data.orphan_count !== null) {
    return data;
  }
  const hoisted = pickHoistedBacklogFields(view, step);
  if (hoisted.orphan_count !== undefined) {
    return { ...hoisted, orphan_reports: data?.orphan_reports ?? [] };
  }
  const compact = compactExecuteSummary(view);
  if (compact?.summary?.kind === 'diagnostics.backlog') {
    return compact.summary;
  }
  const stepRow = Array.isArray(compact?.steps)
    ? compact.steps.find((s) => s?.summary?.orphan_count !== undefined)
    : null;
  if (stepRow?.summary) return stepRow.summary;
  return null;
}

/** Merge repair metrics onto the reports step in a merged intake view. */
export function patchIntakeViewWithBacklogRepair(view, repairView) {
  const metrics = extractBacklogMetricsFromExecute(repairView);
  if (metrics == null || metrics.orphan_count === undefined) return view;
  const steps = responseSteps(view);
  if (!steps.length) return view;
  const nextSteps = steps.map((s) => {
    const isReports =
      s?.id === 'reports' || s?.action === 'diagnostics.reports.backlog_summary';
    if (!isReports) return s;
    const hoists = pickHoistedBacklogFields(metrics);
    const baseResult =
      s.result && typeof s.result === 'object' && Object.keys(s.result).length > 0
        ? s.result
        : { ok: true };
    return {
      ...s,
      ...hoists,
      intake_backlog_repair: true,
      result: {
        ...baseResult,
        data: { ...(baseResult.data && typeof baseResult.data === 'object' ? baseResult.data : {}), ...metrics },
      },
    };
  });
  if (Array.isArray(view?.steps)) return { ...view, steps: nextSteps };
  if (Array.isArray(view?.data?.steps)) {
    return { ...view, data: { ...view.data, steps: nextSteps } };
  }
  return { ...view, steps: nextSteps };
}