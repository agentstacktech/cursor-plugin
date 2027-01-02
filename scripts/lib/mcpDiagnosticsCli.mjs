/**
 * Diagnostics report CLI — resolve / list without JSON batch files.
 */

import { readFile } from 'node:fs/promises';
import { paramsFromTail, peelArgvFlags } from './mcpOpParams.mjs';
import { operatorBatchOptions } from './mcpOpPresets.mjs';

const REPORT_IDS_FILE = [
  {
    names: ['--report-ids-file'],
    assign: (b, v) => { b.reportIdsFile = v; },
  },
  {
    names: ['--note-file', '--summary-file'],
    assign: (b, v) => { b.noteFile = v; },
  },
];

function parseReportIdsParam(params) {
  const raw = params.report_ids ?? params.report_id_list;
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return null;
    if (text.includes(',')) {
      return text
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
    return [text];
  }
  return null;
}

const REPORT_RESOLVE_SUMMARY_MAX = 240;

function capReportResolveSummary(text) {
  const s = String(text || '').trim().replace(/\s+/g, ' ');
  if (s.length <= REPORT_RESOLVE_SUMMARY_MAX) return s;
  return `${s.slice(0, REPORT_RESOLVE_SUMMARY_MAX - 1)}…`;
}

function resolutionKindFromParams(params) {
  const kind = String(params.resolution_kind ?? params.resolutionKind ?? '').trim().toLowerCase();
  return kind || undefined;
}

function attachResolutionFields(params, peeled, summary) {
  const out = {
    status: String(params.status || 'resolved'),
    summary,
    resolution_summary: summary,
  };
  const kind = resolutionKindFromParams(params);
  if (kind) out.resolution_kind = kind;
  return out;
}

async function resolveReportSummary(params, peeled) {
  const inline = String(params.summary ?? params.note ?? '').trim();
  if (inline) return capReportResolveSummary(inline);
  if (peeled?.noteFile) {
    const text = await readFile(peeled.noteFile, 'utf8');
    return capReportResolveSummary(text);
  }
  const summaryPath = String(
    params.summary_file ?? params['summary-file'] ?? '',
  ).trim();
  if (summaryPath) {
    const text = await readFile(summaryPath, 'utf8');
    return capReportResolveSummary(text);
  }
  throw Object.assign(
    new Error('summary= or --note-file required (resolution evidence for manifest)'),
    { code: 'EARGS' },
  );
}

export async function reportResolveParamsFromTail(projectId, tail) {
  const peeled = peelArgvFlags(tail, REPORT_IDS_FILE);
  const params = paramsFromTail(projectId, peeled.rest);
  const rid = String(params.report_id || '').trim();
  if (!rid) {
    throw Object.assign(new Error('report_id= required'), { code: 'EARGS' });
  }
  const summary = await resolveReportSummary(params, peeled);
  const out = {
    report_id: rid,
    ...attachResolutionFields(params, peeled, summary),
  };
  const homeRaw = params.home_project_id ?? params.homeProjectId;
  if (homeRaw !== undefined && String(homeRaw).trim() !== '') {
    out.home_project_id = Number(homeRaw);
  }
  return out;
}

/** preflight + N report_update steps in one MCP batch (one round trip). */
export function reportResolveOpsBatch(
  projectId,
  mutateSteps,
  { skipPreflight = false } = {},
) {
  const pid = Number(projectId);
  const mut = Array.isArray(mutateSteps) ? mutateSteps : [];
  const steps = [];
  if (!skipPreflight && mut[0]?.params) {
    const p = mut[0].params;
    const actionParams = {
      report_id: p.report_id || p.report_ids?.[0],
      status: p.status,
    };
    if (p.resolution_kind) {
      actionParams.resolution_kind = p.resolution_kind;
    }
    if (p.home_project_id != null) {
      actionParams.home_project_id = p.home_project_id;
    }
    steps.push({
      id: 'preflight-report-resolve',
      action: 'preflight.check',
      params: {
        project_id: pid,
        action: 'diagnostics.report_update',
        action_params: actionParams,
      },
    });
  }
  for (const s of mut) {
    steps.push({
      id: s.id || 'report-resolve',
      action: s.action || 'diagnostics.report_update',
      params: s.params,
    });
  }
  return {
    context: { project_id: pid },
    steps,
  };
}

/** preflight.check(action=…) → report_update — fail fast when Postgres circuit is open. */
/** One POST: backlog → manifest reconcile → resolved WG → ingest orphans (ladder DoD). */
/** Node ids from reconcile_resolved_wg_leaves step data (full or compact). */
export function reconcileWgCandidateNodeIds(payload) {
  const data = payload?.data ?? payload?.result?.data ?? payload;
  if (!data || typeof data !== 'object') return [];
  const fromList = Array.isArray(data.candidates)
    ? data.candidates.map((c) => String(c?.node_id || '').trim()).filter(Boolean)
    : [];
  if (fromList.length) return [...new Set(fromList)];
  const top = data.candidate_node_ids;
  if (Array.isArray(top)) {
    return [...new Set(top.map((id) => String(id || '').trim()).filter(Boolean))];
  }
  return [];
}

export function reconcileResolvedWgBatch(projectId, { dry_run = true, limit = 25 } = {}) {
  const pid = Number(projectId);
  const lim = Math.max(1, Math.min(Number(limit) || 25, 50));
  return {
    context: { project_id: pid },
    options: operatorBatchOptions('mcp-op reconcile-resolved-wg'),
    steps: [
      {
        id: 'reconcile_wg',
        action: 'diagnostics.reports.reconcile_projections',
        params: {
          project_id: pid,
          target: 'resolved_wg_leaves',
          dry_run: dry_run !== false && dry_run !== 'false',
          limit: lim,
        },
      },
    ],
  };
}

export function reportPlaneDodBatch(projectId, rawParams = {}) {
  const pid = Number(projectId);
  const dryRun = rawParams.dry_run !== false && rawParams.dry_run !== 'false';
  const limit = Math.max(1, Math.min(Number(rawParams.limit) || 20, 50));
  return {
    context: { project_id: pid },
    options: operatorBatchOptions('mcp-op report-plane-dod'),
    steps: [
      {
        id: 'backlog',
        action: 'diagnostics.reports.backlog_summary',
        params: { project_id: pid, manifest_only: true },
      },
      {
        id: 'open_manifest',
        action: 'diagnostics.reports.reconcile_projections',
        params: { project_id: pid, target: 'open_manifest', dry_run: dryRun },
      },
      {
        id: 'resolved_wg',
        action: 'diagnostics.reports.reconcile_projections',
        params: {
          project_id: pid,
          target: 'resolved_wg_leaves',
          dry_run: dryRun,
          limit,
          // Server default 50; dry_run hygiene does not need a 200-row resolved scan.
          scan_limit: Math.max(50, limit * 2),
        },
      },
      {
        id: 'ingest_orphans',
        action: 'diagnostics.reports.ingest_orphans',
        params: {
          project_id: pid,
          dry_run: dryRun,
          limit: Math.min(limit, 10),
          manifest_only: true,
        },
      },
    ],
  };
}

export function reportResolveBatch(projectId, resolveParams, { skipPreflight = false } = {}) {
  const pid = Number(projectId);
  return reportResolveOpsBatch(
    pid,
    [
      {
        id: 'report-resolve',
        action: 'diagnostics.report_update',
        params: {
          ...(resolveParams.home_project_id != null ? {} : { project_id: pid }),
          ...resolveParams,
        },
      },
    ],
    { skipPreflight },
  );
}

export function reportLinkParamsFromTail(projectId, tail) {
  const params = paramsFromTail(projectId, tail);
  const rid = String(params.report_id || '').trim();
  const planTaskId = String(
    params.plan_task_id || params.node_id || '',
  ).trim();
  if (!rid) {
    throw Object.assign(new Error('report_id= required'), { code: 'EARGS' });
  }
  if (!planTaskId) {
    throw Object.assign(
      new Error('plan_task_id= or node_id= required (WG slug or rpt-rpt_…)'),
      { code: 'EARGS' },
    );
  }
  const out = {
    project_id: Number(projectId),
    report_id: rid,
    plan_task_id: planTaskId,
  };
  return out;
}

/** preflight.check(action=…) → report_link_wg — correct operator mesh params. */
export function reportLinkBatch(projectId, linkParams, { skipPreflight = false } = {}) {
  const pid = Number(projectId);
  const steps = [];
  if (!skipPreflight) {
    steps.push({
      id: 'preflight-report-link',
      action: 'preflight.check',
      params: {
        project_id: pid,
        action: 'diagnostics.report_link_wg',
        action_params: {
          report_id: linkParams.report_id,
          plan_task_id: linkParams.plan_task_id,
        },
      },
    });
  }
  steps.push({
    id: 'report-link',
    action: 'diagnostics.report_link_wg',
    params: { project_id: pid, ...linkParams },
  });
  return {
    context: { project_id: pid },
    steps,
  };
}

export async function reportResolveManyStepsFromTail(projectId, tail) {
  const peeled = peelArgvFlags(tail, REPORT_IDS_FILE);
  const params = paramsFromTail(projectId, peeled.rest);
  let ids = parseReportIdsParam(params);
  if (peeled.reportIdsFile) {
    const text = await readFile(peeled.reportIdsFile, 'utf8');
    ids = text
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (!ids?.length) {
    throw Object.assign(
      new Error('report_ids=r1,r2 or --report-ids-file path (one id per line)'),
      { code: 'EARGS' },
    );
  }
  const summary = await resolveReportSummary(params, peeled);
  const capped = ids.slice(0, 50);
  const pid = Number(projectId);
  const homeRaw = params.home_project_id ?? params.homeProjectId;
  const homeScope =
    homeRaw !== undefined && String(homeRaw).trim() !== ''
      ? { home_project_id: Number(homeRaw) }
      : { project_id: pid };
  const fields = attachResolutionFields(params, peeled, summary);
  if (capped.length > 1 && String(fields.status).toLowerCase() === 'resolved') {
    return [
      {
        id: 'report-resolve-batch',
        action: 'diagnostics.report_update',
        params: {
          ...homeScope,
          report_ids: capped,
          ...fields,
        },
      },
    ];
  }
  return capped.map((reportId, index) => ({
    id: capped.length === 1 ? 'report-resolve' : `report-resolve-${index + 1}`,
    action: 'diagnostics.report_update',
    params: {
      ...homeScope,
      report_id: reportId,
      ...fields,
    },
  }));
}