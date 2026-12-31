/**
 * VPS bus_intake_latest.json merged_actionable parity.
 * @see deploy/vps/scripts/_bus_intake_batch.py assemble_bus_intake_snapshot
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compactErrorText,
  compactExecuteSummary,
  stepResultData,
} from './mcpCompactSummary.mjs';
import { pickHoistedBacklogFields } from './mcpWireHoistKeys.mjs';
import {
  planRevisionFromIntakeResponse,
  responseSteps,
} from './mcpIntakePhased.mjs';
import { intakeTailSkipsBacklogSummary } from './mcpOpPresets.mjs';

const INTAKE_ARTIFACT_MAX_AGE_MS = 45 * 60 * 1000;
const _libDir = dirname(fileURLToPath(import.meta.url));
/** Repo-root artifact (same path as mcp-op DEFAULT_MCP_INTAKE_ARTIFACT). */
export const INTAKE_ARTIFACT_PATH = join(
  _libDir,
  '..',
  '..',
  '..',
  '..',
  'docs',
  '_generated',
  'bus_intake_latest.json',
);

/** Reuse last good backlog metrics when tail omitted backlog_summary (avoids duplicate HTTP). */
export function readRecentArtifactBacklogMetrics(projectId, planRevision = 0) {
  try {
    const raw = JSON.parse(readFileSync(INTAKE_ARTIFACT_PATH, 'utf8'));
    if (!raw?.ok || Number(raw.project_id) !== Number(projectId)) return null;
    const polled = Date.parse(String(raw.polled_at || ''));
    if (!Number.isFinite(polled) || Date.now() - polled > INTAKE_ARTIFACT_MAX_AGE_MS) {
      return null;
    }
    const rev = Number(raw.graph_revision ?? raw.plan_revision ?? 0);
    if (planRevision > 0 && rev > 0 && rev !== planRevision) return null;
    const ob = raw.orphan_backlog;
    if (
      !ob ||
      ob.orphan_count_source === 'missing' ||
      ob.orphan_count_source === 'skip_orphan_zero'
    ) {
      return null;
    }
    if (ob.orphan_count === undefined || ob.orphan_count === null) return null;
    const wire =
      extractBacklogMetricsFromExecute(raw.execute ?? raw) ??
      extractBacklogMetricsFromExecute(raw);
    const orphan_count_source =
      ob.orphan_count_source === 'backlog_summary' && wire?.orphan_count_source
        ? wire.orphan_count_source
        : ob.orphan_count_source ?? wire?.orphan_count_source ?? 'manifest_only';
    const open_count = ob.open_count ?? wire?.open_count;
    if (open_count == null) return null;
    return {
      orphan_count: ob.orphan_count,
      orphan_ingestable_count: ob.orphan_ingestable_count ?? wire?.orphan_ingestable_count ?? 0,
      orphan_count_source,
      open_count,
      open_count_audited: ob.open_count_audited ?? wire?.open_count_audited,
      graph_revision: rev || planRevision || wire?.graph_revision || undefined,
      cache_hit: true,
      intake_backlog_artifact_reuse: true,
      intake_plan_skip_ok: Date.now() - polled <= 60_000,
    };
  } catch {
    return null;
  }
}

/** Carry open_queue counts on skip-tail polls without injectIntakeBacklogRepair HTTP. */
export function readRecentArtifactOpenCounts(projectId, planRevision = 0) {
  try {
    const raw = JSON.parse(readFileSync(INTAKE_ARTIFACT_PATH, 'utf8'));
    if (!raw?.ok || Number(raw.project_id) !== Number(projectId)) return null;
    const polled = Date.parse(String(raw.polled_at || ''));
    if (!Number.isFinite(polled) || Date.now() - polled > INTAKE_ARTIFACT_MAX_AGE_MS) {
      return null;
    }
    const rev = Number(raw.graph_revision ?? raw.plan_revision ?? 0);
    if (planRevision > 0 && rev > 0 && rev !== planRevision) return null;
    const open_count = raw.orphan_backlog?.open_count;
    if (open_count === undefined || open_count === null) return null;
    return {
      open_count,
      open_count_audited: raw.orphan_backlog?.open_count_audited,
    };
  } catch {
    return null;
  }
}

export function repairViewFromArtifactMetrics(metrics) {
  const hoists = pickHoistedBacklogFields(metrics);
  return {
    ok: true,
    steps: [
      {
        id: 'reports',
        action: 'diagnostics.reports.backlog_summary',
        status: 'success',
        intake_backlog_repair: true,
        ...hoists,
        result: { ok: true, data: metrics },
      },
    ],
  };
}

function revisionFromStep(step) {
  if (!step) return { plan_revision: null, graph_revision: null };
  const data = stepResultData(step);
  const payload = data?.data ?? data;
  const rev = Number(payload?.plan_revision ?? payload?.graph_revision ?? payload?.revision ?? 0);
  const n = Number.isFinite(rev) && rev >= 0 ? rev : null;
  return { plan_revision: n, graph_revision: n };
}

function workNextOrphanPanel(view) {
  const steps = responseSteps(view);
  const wn = steps.find((s) => s?.action === 'agents.work_next');
  if (!wn) return null;
  const data = stepResultData(wn);
  const payload = data?.data ?? data;
  if (!payload || typeof payload !== 'object') return null;
  const panel = payload.orphan_backlog_panel || payload.orphan_backlog_top3;
  return panel && typeof panel === 'object' ? panel : null;
}

function orphanCountFromWorkNext(view) {
  const panel = workNextOrphanPanel(view);
  if (panel && Number.isFinite(Number(panel.orphan_count))) {
    return Number(panel.orphan_count);
  }
  return null;
}

function orphanIngestableIdsFromWorkNext(view) {
  const panel = workNextOrphanPanel(view);
  if (!panel || !Array.isArray(panel.items)) return [];
  const ids = [];
  for (const row of panel.items) {
    const rid = String(row?.report_id || '').trim();
    if (rid) ids.push(rid);
  }
  return ids;
}

function skipOrphanZeroBacklog() {
  return {
    orphan_count: null,
    top: [],
    suggested_ids: [],
    ingestable_ids: [],
    orphan_count_source: 'skip_orphan_zero',
    intakeBacklogMetricsMissing: true,
  };
}

function backlogFromView(view) {
  const steps = responseSteps(view);
  if (intakeTailSkipsBacklogSummary()) {
    const hasReports = steps.some(
      (s) => s?.action === 'diagnostics.reports.backlog_summary',
    );
    if (!hasReports) {
      return skipOrphanZeroBacklog();
    }
  }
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
    const payload = stepResultData(step);
    return {
      orphan_count: Number(reportsStepHoists.orphan_count),
      orphan_ingestable_count:
        reportsStepHoists.orphan_ingestable_count !== undefined
          ? Number(reportsStepHoists.orphan_ingestable_count)
          : null,
      top: [],
      suggested_ids: [],
      ingestable_ids: [],
      orphan_count_source:
        reportsStepHoists.orphan_count_source ??
        payload?.orphan_count_source ??
        'backlog_summary',
      open_count: reportsStepHoists.open_count ?? payload?.open_count,
      open_count_audited:
        reportsStepHoists.open_count_audited ?? payload?.open_count_audited,
    };
  }
  if (!step) {
    if (intakeTailSkipsBacklogSummary()) {
      return skipOrphanZeroBacklog();
    }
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
  const planData = planStep ? stepResultData(planStep) : null;
  const planPayload = planData?.data ?? planData;
  const countsByStatus =
    planPayload?.counts_by_status ??
    planPayload?.summary?.counts_by_status ??
    planData?.counts_by_status ??
    null;
  const graphLimits =
    wgData?.graph_limits ??
    wgData?.data?.graph_limits ??
    wgData?.plan_graph?.graph_limits ??
    wgStep?.graph_limits ??
    planPayload?.graph_limits ??
    planPayload?.plan_graph?.graph_limits ??
    null;
  const ingestReady =
    graphLimits?.ingest_ready ??
    wgData?.ingest_ready ??
    wgStep?.ingest_ready;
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
  const wgSkipped = !wgStep;
  let prefer =
    orphanN != null &&
    orphanN > 0 &&
    ingestableN != null &&
    Number(ingestableN) > 0
      ? 'orphan_ingest'
      : backlog.orphan_count_source === 'missing'
        ? 'backlog_summary_refresh'
        : 'work_next';
  const pending = pendingInboxFromView(view);
  let actionIds =
    ingestableN != null &&
    Number(ingestableN) > 0 &&
    backlog.ingestable_ids?.length
      ? backlog.ingestable_ids
      : ingestableN === 0 && orphanN != null && Number(orphanN) > 0
        ? []
        : backlog.suggested_ids;
  if (
    ingestableN != null &&
    Number(ingestableN) > 0 &&
    (!actionIds || actionIds.length === 0)
  ) {
    const fromWn = orphanIngestableIdsFromWorkNext(view);
    if (fromWn.length) actionIds = fromWn;
  }
  const tailSkipsBacklog = intakeTailSkipsBacklogSummary();
  const wireBacklog = extractBacklogMetricsFromExecute(view);
  let openCount = backlog.open_count ?? wireBacklog?.open_count;
  let openCountAudited =
    backlog.open_count_audited ?? wireBacklog?.open_count_audited;
  let intakeOpenCountCarried = false;
  if (tailSkipsBacklog && openCount == null) {
    const carried = readRecentArtifactOpenCounts(projectId, planRevN);
    if (carried) {
      openCount = carried.open_count;
      openCountAudited = carried.open_count_audited ?? openCountAudited;
      intakeOpenCountCarried = true;
    }
  }
  if (
    wgSkipped &&
    orphanN === 0 &&
    (openCount === 0 || (openCount == null && backlog.open_count === 0))
  ) {
    prefer = 'idle';
  }
  return {
    project_id: projectId,
    plan_revision: wgRev.plan_revision ?? planRev.plan_revision,
    graph_revision: wgRev.graph_revision ?? planRev.graph_revision,
    plan_revision_at_intake: planRevisionAtIntake,
    ...(countsByStatus && typeof countsByStatus === 'object'
      ? { counts_by_status: countsByStatus, plan_summary: { counts_by_status: countsByStatus } }
      : {}),
    intake_tail_backlog_skipped: tailSkipsBacklog,
    intake_tail_wg_skipped: wgSkipped,
    ...(tailSkipsBacklog
      ? {
          intake_tail_note:
            'backlog_summary omitted; work_next without orphan expand — run AGENTSTACK_MCP_INTAKE_FULL_BACKLOG=1 for full audit',
          ...(intakeOpenCountCarried ? { intake_open_count_carried: true } : {}),
        }
      : {}),
    ...(wgSkipped
      ? {
          intake_tail_wg_note:
            'work_next omitted (open+orphan zero on recent artifact) — npm run mcp:op -- work-next for WG; AGENTSTACK_MCP_INTAKE_WG_EVERY_POLL=1 to force wg on every intake',
        }
      : {}),
    orphan_backlog: {
      orphan_count: backlog.orphan_count,
      orphan_ingestable_count: backlog.orphan_ingestable_count ?? null,
      top: backlog.top,
      orphan_count_source: backlog.orphan_count_source,
      ...(backlog.intakeBacklogMetricsMissing === true
        ? { intakeBacklogMetricsMissing: true }
        : {}),
      ...(openCount != null ? { open_count: openCount } : {}),
      ...(openCountAudited != null ? { open_count_audited: openCountAudited } : {}),
      ...(wireBacklog?.tenant_open_count != null
        ? { tenant_open_count: wireBacklog.tenant_open_count }
        : {}),
      ...(wireBacklog?.census_sot === false ? { census_sot: false } : {}),
      ...(wireBacklog?.open_count_manifest_global != null
        ? { open_count_manifest_global: wireBacklog.open_count_manifest_global }
        : {}),
      ...(wireBacklog?.ecosystem_open_headline != null
        ? { ecosystem_open_headline: wireBacklog.ecosystem_open_headline }
        : {}),
      ...(backlog.orphan_count_work_next != null
        ? { orphan_count_work_next: backlog.orphan_count_work_next }
        : {}),
    },
    merged_actionable: {
      prefer,
      report_ids: actionIds,
      suggested_report_ids: actionIds,
      ...(prefer === 'orphan_ingest' && ingestReady === false
        ? {
            before_apply: 'npm run mcp:exec -- --project-id 1 agents.plan_heal_leaf dry_run=true',
          }
        : {}),
      ...(ingestReady === true || ingestReady === false
        ? { ingest_ready: ingestReady }
        : {}),
      ...(claimRequiresFullHydrate
        ? {
            operator_claim_requires_full_hydrate: true,
            before_claim: 'npm run mcp:op -- work-next',
          }
        : wgSkipped
          ? {
              before_wg:
                'npm run mcp:op -- work-next detail=full include_execution_eligibility=true',
            }
          : {}),
      pending_inbox_handles: pending
        .map((p) => (typeof p === 'object' ? p.handle : null))
        .filter(Boolean),
    },
    pending_inbox: pending,
  };
}

const BACKLOG_DEPLOY_SKEW_RE =
  /stamp_backlog_open_manifest_census\(\) got an unexpected keyword argument ['']manifest_revision['']/;

/** Prod substrate skew — repair fetch repeats the same execution_error. */
export function intakeBacklogDeploySkewFromStep(step) {
  if (!step || step?.action !== 'diagnostics.reports.backlog_summary') {
    return false;
  }
  const chunks = [
    compactErrorText(step.error_message || step.error),
    compactErrorText(step?.result?.message),
    compactErrorText(step?.result?.data?.message),
    compactErrorText(step?.result?.data?.reason),
  ];
  return chunks.some((text) => BACKLOG_DEPLOY_SKEW_RE.test(String(text || '')));
}

export function intakeBacklogDeploySkewFromView(view) {
  const steps = responseSteps(view);
  const reportsStep = steps.find(
    (s) => s?.action === 'diagnostics.reports.backlog_summary',
  );
  return intakeBacklogDeploySkewFromStep(reportsStep);
}

/** True when intake wire omitted backlog counts (compact batch before server hoists ship). */
export function intakeBacklogMetricsMissing(view) {
  const steps = responseSteps(view);
  const reportsStep = steps.find(
    (s) => s?.action === 'diagnostics.reports.backlog_summary',
  );
  if (intakeBacklogDeploySkewFromStep(reportsStep)) {
    return false;
  }
  // Skip-tail without reports step: orphan count unknown until repair (not a fake zero).
  if (intakeTailSkipsBacklogSummary() && !reportsStep) {
    const b = backlogFromView(view);
    if (b.orphan_count_source === 'skip_orphan_zero') {
      const steps = responseSteps(view);
      const planRevN = planRevisionFromIntakeResponse({ ok: true, steps });
      const pid = Number(view?.project_id ?? view?.context?.project_id ?? 1);
      const carried = readRecentArtifactOpenCounts(pid, planRevN);
      if (carried?.open_count != null) return false;
      return true;
    }
    return false;
  }
  if (reportsStep && pickHoistedBacklogFields(reportsStep).orphan_count !== undefined) {
    const payload = stepResultData(reportsStep);
  const plane = payload?.open_count_plane;
    if (plane && typeof plane === 'object' && plane.reports != null) return false;
    const open =
      pickHoistedBacklogFields(reportsStep).open_count ?? payload?.open_count;
    if (open != null) return false;
    if (intakeTailSkipsBacklogSummary()) return false;
    return false;
  }
  const wnOrphans = orphanCountFromWorkNext(view);
  if (wnOrphans != null && reportsStep) {
    const reportsFailed =
      String(reportsStep.status || '').toLowerCase() !== 'success';
    const reportsThin =
      pickHoistedBacklogFields(reportsStep).orphan_count === undefined;
    if (reportsFailed || reportsThin) {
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

/** Insert or patch reports step after a repair execute (tail may omit backlog_summary). */
export function injectIntakeBacklogRepair(view, repairView) {
  const metrics = extractBacklogMetricsFromExecute(repairView);
  if (metrics == null || metrics.orphan_count === undefined) return view;
  const steps = responseSteps(view);
  const hasReports = steps.some(
    (s) =>
      s?.id === 'reports' || s?.action === 'diagnostics.reports.backlog_summary',
  );
  if (hasReports) {
    return patchIntakeViewWithBacklogRepair(view, repairView);
  }
  const hoists = pickHoistedBacklogFields(metrics);
  const synthetic = {
    id: 'reports',
    action: 'diagnostics.reports.backlog_summary',
    status: 'success',
    ok: true,
    success: true,
    intake_backlog_repair: true,
    ...hoists,
    result: { ok: true, data: metrics },
  };
  const nextSteps = [...steps, synthetic];
  if (Array.isArray(view?.steps)) return { ...view, steps: nextSteps };
  if (Array.isArray(view?.data?.steps)) {
    return { ...view, data: { ...view.data, steps: nextSteps } };
  }
  return { ...view, steps: nextSteps };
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