/**
 * Token-saving summaries of agentstack.execute step payloads.
 * Failed-step hoisting: extractFailedStepMeta (SDK parseMcpExecuteUiOutcome parity).
 */
import { extractFailedStepMeta } from './mcpOpUiOutcome.mjs';
import {
  MCP_DIAGNOSTICS_BACKLOG_HOIST_KEYS,
  pickHoistedBacklogFields,
} from './mcpWireHoistKeys.mjs';

export function stepResultData(step) {
  const r = step?.result;
  const summaryHoist =
    r?.summary && typeof r.summary === 'object' && r.summary.orphan_count !== undefined
      ? r.summary
      : step?.summary &&
          typeof step.summary === 'object' &&
          step.summary.orphan_count !== undefined
        ? step.summary
        : null;
  if (summaryHoist) {
    return { ...summaryHoist, ...pickHoistedBacklogFields(step, r) };
  }
  if (r?.data && typeof r.data === 'object') {
    return { ...r.data, ...pickHoistedBacklogFields(r, step) };
  }
  if (r && typeof r === 'object' && Object.keys(r).length > 0) {
    return { ...r, ...pickHoistedBacklogFields(step) };
  }
  const hoisted = pickHoistedBacklogFields(step?.result, step);
  if (Object.keys(hoisted).length > 0) return hoisted;
  const rootHoist = pickHoistedBacklogFields(step);
  if (Object.keys(rootHoist).length > 0) return rootHoist;
  return step?.data;
}

function stepData(step) {
  return stepResultData(step);
}

function pick(obj, keys) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const k of keys) {
    if (obj[k] !== undefined) out[k] = obj[k];
  }
  return out;
}

const EXECUTE_TIMING_KEYS = [
  'ingress_ms',
  'hydrate_ms',
  'preflight_ms',
  'run_steps_ms',
  'serialize_ms',
  'acquire_wait_ms',
  'batch_gate_ms',
  'event_loop_lag_ms',
];

function compactExecuteTimings(executeResponse) {
  const raw =
    executeResponse?.timings ??
    executeResponse?.data?.timings ??
    executeResponse?.data?.summary?.timings;
  if (!raw || typeof raw !== 'object') return undefined;
  const picked = pick(raw, EXECUTE_TIMING_KEYS);
  return Object.keys(picked).length > 0 ? picked : undefined;
}

function inboxSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  if (typeof data.poll_status === 'string') {
    return {
      poll_status: data.poll_status,
      unacked_complete: data.unacked_inbound_count_complete,
      total_unacked: data.total_unacked_inbound,
      by_handle: Array.isArray(data.by_handle)
        ? data.by_handle.map((h) => ({
            handle: h.handle,
            unacked: h.unacked_count,
            ok: h.ok,
          }))
        : undefined,
    };
  }
  if (Array.isArray(data.by_handle)) {
    return {
      by_handle: data.by_handle.map((h) => ({
        handle: h.handle,
        unacked: h.unacked_count,
        ok: h.ok,
      })),
    };
  }
  return pick(data, ['unacked_count', 'messages', 'handle']);
}

function workNextSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  const packet = data.packet || data;
  const candidates = packet.work_candidates ?? data.work_candidates;
  const candidateIds = Array.isArray(candidates)
    ? candidates
        .slice(0, 3)
        .map((r) => r?.node_id)
        .filter(Boolean)
    : undefined;
  const nextWork = data.next_work ?? packet.next_work;
  const blockedWork = packet.blocked_work ?? data.blocked_work;
  const blockedHead =
    Array.isArray(blockedWork) && blockedWork[0] && typeof blockedWork[0] === 'object'
      ? blockedWork[0]
      : null;
  const rootNext =
    Array.isArray(data.next_actions) && data.next_actions[0] && typeof data.next_actions[0] === 'object'
      ? data.next_actions[0]
      : null;
  const rootNextParams =
    rootNext?.params && typeof rootNext.params === 'object' ? rootNext.params : null;
  return {
    state: data.state ?? packet.state,
    reason: data.reason ?? packet.reason ?? rootNext?.reason,
    blocked_reason_code:
      data.blocked_reason_code ??
      packet.blocked_reason_code ??
      blockedHead?.reason_code ??
      blockedHead?.blocked_reason,
    blocked_node_id:
      data.blocked_node_id ?? packet.blocked_node_id ?? blockedHead?.node_id,
    node_id:
      data.focus_node_id ??
      packet.focus_node_id ??
      data.node_id ??
      packet.node_id ??
      blockedHead?.node_id ??
      rootNextParams?.node_id ??
      (nextWork != null && typeof nextWork === 'object' ? nextWork.node_id : undefined),
    next_action:
      rootNext?.action ??
      packet.next_action?.action ??
      data.next_action?.action ??
      (typeof data.next_action === 'string' ? data.next_action : undefined),
    recovery_actions:
      data.recovery_actions ?? packet.recovery_actions,
    work_candidates_count: Array.isArray(candidates) ? candidates.length : undefined,
    work_candidates_top: candidateIds,
    work_graph_policy: packet.work_graph_policy ?? data.work_graph_policy,
    fleet_skipped: data.fleet_skipped ?? packet.fleet_skipped,
    hydrate_contract: data.hydrate_contract ?? packet.hydrate_contract,
    claim_allowed:
      (data.hydrate_contract ?? packet.hydrate_contract)?.claim_allowed ??
      (data.operator_claim_requires_full_hydrate === true ||
      packet.operator_claim_requires_full_hydrate === true
        ? false
        : undefined),
    fleet_loaded: (data.hydrate_contract ?? packet.hydrate_contract)?.fleet_loaded,
    eligibility_hint:
      data.diagnostics?.eligibility_honesty?.hint ??
      packet.diagnostics?.eligibility_honesty?.hint,
    operator_note:
      data.operator_note ??
      packet.operator_note ??
      (data.rank_only === true || packet.rank_only === true
        ? 'rank_only: run work_next detail=full include_execution_eligibility=true before plan_claim'
        : undefined),
    orphan_backlog_top3: data.expand?.orphan_backlog_top3 ?? data.orphan_backlog_top3,
  };
}

function planCleanupPreviewSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  const cp = data.cleanup_preview;
  if (!cp || typeof cp !== 'object') {
    return pick(data, ['home', 'project_id']);
  }
  return {
    archivable_leaf_total_count: cp.archivable_leaf_total_count,
    archivable_branch_count: cp.archivable_branch_count,
    bytes_estimate: cp.bytes_estimate,
    byte_pressure: cp.byte_pressure,
    ingest_ready: cp.ingest_ready,
  };
}

function backlogSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  const out = {
    ...pickHoistedBacklogFields(data),
    orphan_count: data.orphan_count,
    orphan_ingestable_count: data.orphan_ingestable_count,
    open_count: data.open_count,
    cache_hit: data.cache_hit === true || data.cache_meta?.hit === true,
    top_orphan_ids: Array.isArray(data.orphan_reports)
      ? data.orphan_reports.slice(0, 5).map((r) => r.id || r.report_id)
      : undefined,
  };
  if (data.ingest_ready === false || data.ingest_ready === true) {
    out.ingest_ready = data.ingest_ready;
  }
  if (data.dry_run === true) {
    out.dry_run = true;
  }
  if (data.count !== undefined) {
    out.count = data.count;
  }
  return out;
}

function graphHealthSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  const cleanup = data.cleanup_preview ?? data.graph_health?.cleanup_preview;
  const limits = data.graph_limits ?? data.plan_graph?.limits ?? data.graph_health?.graph_limits;
  return {
    health_ok: data.health_ok,
    finding_count: data.finding_count,
    ingest_ready: limits?.ingest_ready,
    bytes_estimate: limits?.bytes_estimate ?? cleanup?.bytes_estimate,
    byte_pressure: limits?.byte_pressure ?? cleanup?.byte_pressure,
    spill_incomplete: limits?.spill_incomplete,
    archivable_leaf_total_count: cleanup?.archivable_leaf_total_count,
    recommended_follow_up: data.recommended_follow_up,
  };
}

function planHealLeafSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  const out = pick(data, [
    'dry_run',
    'healed',
    'mode',
    'bytes_before',
    'bytes_after',
    'bytes_saved',
    'revision',
    'leaf_revision',
    'ingest_ready',
    'serialized_write_blocked',
    'error_code',
  ]);
  if (data.graph_limits && typeof data.graph_limits === 'object') {
    out.ingest_ready = out.ingest_ready ?? data.graph_limits.ingest_ready;
    out.bytes_estimate = data.graph_limits.bytes_estimate;
  }
  return out;
}

function hostingGitSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  return pick(data, [
    'bucket_id',
    'last_build_status',
    'active_job',
    'live_dev_sha',
    'live_prod_sha',
    'can_promote',
    'last_job_id',
  ]);
}

const BY_ACTION = {
  'bots.bus.inbox_operator_intake': inboxSummary,
  'bots.bus.inbox': (data) => inboxSummary(data),
  'bots.bus.reply': (data) =>
    pick(data, ['message_id', 'provider_message_id', 'conversation_id', 'dry_run']),
  'bots.bus.ask': (data) =>
    pick(data, ['message_id', 'provider_message_id', 'conversation_id', 'dry_run']),
  'bots.bus.send': (data) =>
    pick(data, ['message_id', 'job_id', 'conversation_id', 'dry_run']),
  'agents.work_next': workNextSummary,
  'agents.plan_get': (data) =>
    pick(data, [
      'revision',
      'content_hash',
      'home',
      'scope',
      'shape',
      'summary',
      'graph_empty_reason',
      'node_id',
    ]),
  'agents.plan_claim': (data) =>
    pick(data, ['claimed', 'revision', 'wip_full', 'error_code', 'skipped']),
  'agents.plan_patch': (data) =>
    pick(data, ['revision', 'content_hash', 'applied', 'ops_applied']),
  'agents.plan_apply_proposal': (data) =>
    pick(data, ['revision', 'applied', 'proposal_id']),
  'agents.gates': (data) => {
    if (!data || typeof data !== 'object') return { raw: true };
    const gates = Array.isArray(data.gates) ? data.gates : [];
    const failed = gates.filter((g) => g && g.passed === false).map((g) => g.name || g.detail);
    return {
      all_passed: data.all_passed,
      failed_gates: failed.length ? failed : undefined,
      recovery_hint: data.recovery_hint,
    };
  },
  'agents.promote': (data) =>
    pick(data, ['success', 'gates', 'reason', 'recovery_hint']),
  'diagnostics.reports.backlog_summary': backlogSummary,
  'diagnostics.reports.ingest_orphans': backlogSummary,
  'diagnostics.reports.list': (data) => {
    if (!data || typeof data !== 'object') return { raw: true };
    const rows = data.reports ?? data.items;
    if (!Array.isArray(rows)) return pick(data, ['count', 'total']);
    return {
      count: data.count ?? rows.length,
      ...(data.tombstones_filtered ? { tombstones_filtered: data.tombstones_filtered } : {}),
      top: rows.slice(0, 5).map((r) => ({
        report_id: r.report_id ?? r.id,
        severity: r.severity,
        status: r.status,
      })),
    };
  },
  'agents.graph_health': graphHealthSummary,
  'agents.plan_heal_leaf': planHealLeafSummary,
  'agents.plan_cleanup_preview': planCleanupPreviewSummary,
  'hosting.git.status': hostingGitSummary,
  'hosting.journal.job_status': (data) =>
    pick(data, ['job_id', 'status', 'target', 'built_from_sha', 'error']),
  'scheduler.list_tasks': (data) => {
    if (!data || typeof data !== 'object') return { raw: true };
    const scope = data.effective_scope;
    return {
      count: data.count ?? data.total,
      readiness: data.readiness,
      env_uuid: scope?.env_uuid ?? scope?.head_env_uuid,
      cache_hit: data.cache_meta?.hit === true,
    };
  },
};

function planPatchSummary(data) {
  return BY_ACTION['agents.plan_patch'](data);
}

function planGetCollapsedSummary(data) {
  return BY_ACTION['agents.plan_get'](data);
}

function isPlanPatchCollapsed(data) {
  if (!data || typeof data !== 'object') return false;
  if (data.packet || data.state !== undefined) return false;
  if (data.revision === undefined) return false;
  return (
    data.applied !== undefined ||
    data.ops_applied !== undefined ||
    Array.isArray(data.changed)
  );
}

function isPlanGetCollapsed(data) {
  if (!data || typeof data !== 'object') return false;
  if (data.packet || data.state !== undefined) return false;
  if (data.revision === undefined) return false;
  return (
    data.content_hash !== undefined ||
    data.summary !== undefined ||
    data.graph_empty_reason !== undefined ||
    data.home !== undefined
  );
}

function collapsedDataSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  if (data.profile && typeof data.profile === 'object') {
    const p = data.profile;
    const surface = p.auth_surface && typeof p.auth_surface === 'object' ? p.auth_surface : {};
    return {
      kind: 'auth.profile',
      user_id: p.user_id,
      project_id: p.project_id,
      role: p.role,
      session_ready: surface.session_ready,
      can_execute_mutation: surface.can_execute_mutation,
    };
  }
  if (isPlanPatchCollapsed(data)) {
    return { kind: 'agents.plan_patch', ...planPatchSummary(data) };
  }
  if (isPlanGetCollapsed(data)) {
    return { kind: 'agents.plan_get', ...planGetCollapsedSummary(data) };
  }
  if (data.state !== undefined || data.packet) {
    return { kind: 'agents.work_next', ...workNextSummary(data) };
  }
  if (data.orphan_count !== undefined) {
    return { kind: 'diagnostics.backlog', ...backlogSummary(data) };
  }
  if (data.graph_health !== undefined || data.scan_profile === 'graph_health') {
    return { kind: 'agents.graph_health', ...graphHealthSummary(data) };
  }
  if (Array.isArray(data.reports) && data.count !== undefined) {
    return {
      kind: 'diagnostics.reports.list',
      count: data.count,
      top_report_ids: data.reports.slice(0, 5).map((r) => r.report_id ?? r.id),
    };
  }
  if (data.dry_run === true && Array.isArray(data.candidates) && data.apply_action) {
    return {
      kind: 'diagnostics.reconcile_resolved',
      dry_run: data.dry_run,
      count: data.count,
      candidate_node_ids: data.candidates
        .slice(0, 5)
        .map((c) => (c && typeof c === 'object' ? c.node_id : undefined))
        .filter(Boolean),
    };
  }
  return { keys: Object.keys(data).slice(0, 16) };
}

function batchAllStepsSucceeded(steps) {
  return (
    Array.isArray(steps) &&
    steps.length > 0 &&
    steps.every(
      (s) =>
        String(s?.status || '').toLowerCase() === 'success' ||
        s?.ok === true ||
        s?.success === true,
    )
  );
}

/** Intake tail: WG step may set batch partial_success while every step succeeded. */
export function batchHonestPartial(executeResponse, steps) {
  if (!executeResponse?.partial_success) return false;
  if (!batchAllStepsSucceeded(steps)) return false;
  const failedIds = executeResponse?.failed_step_ids;
  if (Array.isArray(failedIds) && failedIds.length > 0) return false;
  const failedIdx = executeResponse?.failed_step_index;
  if (failedIdx !== undefined && failedIdx !== null && Number(failedIdx) >= 0) {
    return false;
  }
  return true;
}

/** WG terminal/blocked polls keep root ok=true with partial_success — not operator failures. */
function workGraphHonestPartial(executeResponse) {
  if (executeResponse?.ok !== true) return false;
  if (!executeResponse?.partial_success) return false;
  const data = executeResponse?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  return (
    data.state !== undefined ||
    data.packet != null ||
    data.termination_kind != null ||
    data.recovery != null
  );
}

/**
 * @param {object} executeResponse — full execute envelope
 * @param {{ full?: boolean }} opts
 */
export function compactExecuteSummary(executeResponse, opts = {}) {
  if (opts.full) return executeResponse;
  const steps = executeResponse?.data?.steps ?? executeResponse?.steps ?? [];
  const wgPartial = workGraphHonestPartial(executeResponse);
  const intakePartial = batchHonestPartial(executeResponse, steps);
  const envelopeOk =
    (executeResponse?.ok !== false || intakePartial) &&
    executeResponse?.success !== false &&
    (!executeResponse?.partial_success || wgPartial || intakePartial);

  if (!steps || steps.length === 0) {
    if (envelopeOk) {
      const data = executeResponse?.data;
      if (data && typeof data === 'object' && !Array.isArray(data.steps)) {
        const dataForSummary = { ...data };
        if (
          Array.isArray(executeResponse?.next_actions) &&
          !Array.isArray(dataForSummary.next_actions)
        ) {
          dataForSummary.next_actions = executeResponse.next_actions;
        }
        const timings = compactExecuteTimings(executeResponse);
        return {
          ok: true,
          ...(wgPartial ? { partial_success: true } : {}),
          collapsed: true,
          summary: collapsedDataSummary(dataForSummary),
          ...(timings ? { timings } : {}),
          ...(wgPartial && executeResponse?.recovery_hint
            ? { recovery_hint: executeResponse.recovery_hint }
            : {}),
          ...(wgPartial && data.termination_kind
            ? { termination_kind: data.termination_kind }
            : {}),
        };
      }
      const single =
        executeResponse?.data?.steps?.[0] ??
        (Array.isArray(executeResponse?.steps) ? executeResponse.steps[0] : null);
      const stepPayload = single?.result ?? single?.data;
      if (stepPayload && typeof stepPayload === 'object') {
        const timings = compactExecuteTimings(executeResponse);
        return {
          ok: true,
          collapsed: true,
          summary: collapsedDataSummary(stepPayload),
          ...(timings ? { timings } : {}),
        };
      }
      const hoisted = {};
      for (const key of MCP_DIAGNOSTICS_BACKLOG_HOIST_KEYS) {
        if (executeResponse?.[key] !== undefined) hoisted[key] = executeResponse[key];
      }
      if (Object.keys(hoisted).length > 0) {
        return { ok: true, collapsed: true, summary: { kind: 'diagnostics.backlog', ...hoisted } };
      }
    }
    if (wgPartial) {
      const data = executeResponse?.data;
      if (data && typeof data === 'object') {
        return {
          ok: true,
          partial_success: true,
          collapsed: true,
          summary: collapsedDataSummary(data),
          recovery_hint: executeResponse?.recovery_hint,
          termination_kind: data.termination_kind,
        };
      }
    }
    const rootErr = executeResponse?.error;
    if (rootErr && typeof rootErr === 'object' && executeResponse?.ok === false) {
      const code = rootErr.code ?? executeResponse?.error_code;
      const row = {
        ok: false,
        collapsed: true,
        error_code: code,
        error: String(rootErr.message ?? rootErr).slice(0, 240),
        retryable: rootErr.retryable,
        _operator_step_action: executeResponse?._operator_step_action,
      };
      if (/server_busy|pool_saturated/i.test(String(row.error))) {
        row.retry_hint = 'wait 60–120s; npm run mcp:exec -- --project-id 1 system.ping then retry';
      }
      return row;
    }
    const failedAction = executeResponse?.failed_step_action;
    const row = {
      ok: false,
      error_code: executeResponse?.failed_step_error_code ?? executeResponse?.error_code,
      error: executeResponse?.error ?? executeResponse?.message,
      failed_step_action: failedAction,
      failed_step_index: executeResponse?.failed_step_index,
      partial_success: executeResponse?.partial_success,
    };
    const code = String(row.error_code || '').toLowerCase();
    if (
      failedAction &&
      (code === 'client_timeout' || /timeout|aborted/i.test(String(row.error || '')))
    ) {
      row.retry_hint = `npm run mcp:exec -- --project-id 1 --compact ${failedAction}`;
    }
    return row;
  }

  const ok = batchAllStepsSucceeded(steps) && (envelopeOk || intakePartial);

  const compactSteps = steps.map((step) => {
    const base = {
      id: step.id,
      action: step.action,
      ok: String(step.status || '').toLowerCase() === 'success',
    };
    if (!base.ok) {
      const row = {
        ...base,
        error_code: step.error_code,
        error:
          (step.error_message || step.error || '').toString().slice(0, 240) ||
          step.error,
      };
      if (step.error_code === 'client_timeout' && step.action) {
        row.retry_hint = `npm run mcp:exec -- --project-id 1 --compact ${step.action}`;
      }
      return row;
    }
    const data = stepData(step);
    const fn = BY_ACTION[step.action];
    return { ...base, summary: fn ? fn(data) : { keys: data ? Object.keys(data).slice(0, 12) : [] } };
  });

  const failedMeta = extractFailedStepMeta(executeResponse);
  const batchSummary =
    executeResponse?.summary ??
    executeResponse?.data?.summary ??
    (compactSteps.length > 0
      ? {
          total: compactSteps.length,
          succeeded: compactSteps.filter((s) => s.ok).length,
          failed: compactSteps.filter((s) => !s.ok).length,
        }
      : undefined);
  const timings = compactExecuteTimings(executeResponse);
  return {
    ok,
    partial_success: executeResponse?.partial_success,
    failed_step_index:
      executeResponse?.failed_step_index ?? failedMeta.failed_step_index,
    failed_step_action:
      executeResponse?.failed_step_action ?? failedMeta.failed_step_action,
    failed_step_ids: failedMeta.failed_step_ids,
    recovery_hint: failedMeta.recovery_hint,
    summary: batchSummary,
    steps: compactSteps,
    ...(timings ? { timings } : {}),
  };
}