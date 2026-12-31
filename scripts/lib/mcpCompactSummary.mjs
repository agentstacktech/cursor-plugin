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

/** Compact stdout must print the domain message, not ``[object Object]``. */
export function compactErrorText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    const nested =
      value.message ||
      value.reason ||
      (typeof value.error === 'string' ? value.error : value.error?.message);
    if (typeof nested === 'string' && nested.trim()) return nested;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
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

function batchGetSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  const rows = Array.isArray(data.reports) ? data.reports : [];
  const openIds = [];
  let resolvedCount = 0;
  let notFoundCount = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (row.not_found) {
      notFoundCount += 1;
      continue;
    }
    const status = String(row.status || '').trim().toLowerCase();
    if (status === 'resolved' || status === 'closed') {
      resolvedCount += 1;
      continue;
    }
    const rid = row.report_id ?? row.id;
    if (rid) openIds.push(rid);
  }
  const out = {
    count: data.count ?? rows.length,
    open_count: openIds.length,
    resolved_count: resolvedCount,
    not_found_count: notFoundCount,
  };
  if (openIds.length) out.open_report_ids = openIds.slice(0, 20);
  if (data.truncated) out.truncated = true;
  if (data.requested_count !== undefined) out.requested_count = data.requested_count;
  if (Array.isArray(data.omitted_report_ids) && data.omitted_report_ids.length) {
    out.omitted_report_ids = data.omitted_report_ids.slice(0, 20);
  }
  if (data.next_action) out.next_action = data.next_action;
  return out;
}

function inboxSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  const convs = data.conversations;
  const convEmpty = !Array.isArray(convs) || convs.length === 0;
  const compactEnv =
    data.compact_envelope && typeof data.compact_envelope === 'object'
      ? data.compact_envelope
      : null;
  if (convEmpty && compactEnv && (compactEnv.total_unacked ?? 0) > 0) {
    return {
      total_unacked: compactEnv.total_unacked,
      first_message_preview: compactEnv.first_message_preview,
      handle: data.handle ?? data.mailbox_handle,
    };
  }
  if (typeof data.poll_status === 'string') {
    return {
      poll_status: data.poll_status,
      unacked_complete: data.unacked_inbound_count_complete,
      total_unacked: data.unacked_inbound_total ?? data.total_unacked_inbound,
      by_handle: Array.isArray(data.by_handle)
        ? data.by_handle.map((h) => ({
            handle: h.handle,
            unacked: h.unacked_inbound ?? h.unacked_count,
            ok: h.ok,
          }))
        : undefined,
      ack_targets: Array.isArray(data.ack_targets)
        ? data.ack_targets.slice(0, 200).map((row) => ({
            conversation_id: row.conversation_id,
            message_id: row.message_id,
            handle: row.handle,
            provider_message_id: row.provider_message_id,
          }))
        : undefined,
      ack_targets_complete: data.ack_targets_complete,
    };
  }
  if (Array.isArray(data.by_handle)) {
    return {
      by_handle: data.by_handle.map((h) => ({
        handle: h.handle,
        unacked: h.unacked_inbound ?? h.unacked_count,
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
  const recoveryRow =
    (packet.recovery && typeof packet.recovery === 'object' && packet.recovery) ||
    (data.recovery && typeof data.recovery === 'object' && data.recovery) ||
    null;
  const blockedState =
    (data.state ?? packet.state) === 'blocked' || (data.state ?? packet.state) === 'waiting';
  const recoveryReason =
    recoveryRow && typeof recoveryRow.reason === 'string' ? recoveryRow.reason.trim() : '';
  const compactReason = (data.reason ?? packet.reason ?? rootNext?.reason) || recoveryReason;
  const recoveryTarget =
    recoveryRow && typeof recoveryRow.target_node_id === 'string'
      ? recoveryRow.target_node_id.trim()
      : '';
  return {
    state: data.state ?? packet.state,
    reason: compactReason,
    blocked_reason_code:
      data.blocked_reason_code ??
      packet.blocked_reason_code ??
      (blockedState && compactReason ? compactReason : undefined) ??
      blockedHead?.reason_code ??
      blockedHead?.blocked_reason,
    blocked_node_id:
      data.blocked_node_id ??
      packet.blocked_node_id ??
      (recoveryTarget || undefined) ??
      blockedHead?.node_id,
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
    action_readiness: (() => {
      const ar =
        data.action_readiness ??
        packet.action_readiness ??
        (nextWork && typeof nextWork === 'object' ? nextWork.action_readiness : undefined);
      if (!ar || typeof ar !== 'object') return undefined;
      return {
        can_claim: ar.can_claim,
        can_execute: ar.can_execute,
        blocked_reason: ar.blocked_reason,
      };
    })(),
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

function planArchiveBranchSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  return pick(data, [
    'root_id',
    'eligible',
    'archive_count',
    'blocked_node_count',
    'live_child_count',
    'bytes_saved_estimate',
    'dry_run',
    'revision',
    'home',
  ]);
}

function planCleanupApplySummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  const preview = data.cleanup_preview && typeof data.cleanup_preview === 'object'
    ? planCleanupPreviewSummary(data)
    : {};
  return {
    dry_run: data.dry_run,
    archive_count: Array.isArray(data.archive_ids) ? data.archive_ids.length : undefined,
    revision: data.revision,
    bytes_saved_estimate: data.bytes_saved_estimate,
    reason: data.reason,
    ...preview,
  };
}

function planCleanupPreviewSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  const cp = data.cleanup_preview;
  if (!cp || typeof cp !== 'object') {
    return pick(data, ['home', 'project_id']);
  }
  return {
    archivable_leaf_total_count: cp.archivable_leaf_total_count ?? cp.archivable_leaf_count,
    archivable_branch_count:
      cp.archivable_branch_count ?? cp.eligible_branch_total_count ?? cp.eligible_branch_count,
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
  if (data.error_code) {
    out.error_code = data.error_code;
  }
  if (data.retryable === true) {
    out.retryable = true;
  }
  return out;
}

function graphHealthSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  const cleanup = data.cleanup_preview ?? data.graph_health?.cleanup_preview;
  const limits =
    data.graph_limits ??
    data.plan_graph?.graph_limits ??
    data.plan_graph?.limits ??
    data.graph_health?.graph_limits;
  const gh = data.graph_health && typeof data.graph_health === 'object' ? data.graph_health : {};
  const home = data.home ?? gh.home ?? data.plan_graph?.home;
  const graphRevision =
    data.graph_revision ??
    data.revision ??
    gh.revision ??
    limits?.revision ??
    data.plan_graph?.revision;
  return {
    health_ok: data.health_ok,
    finding_count: data.finding_count,
    revision: data.revision ?? gh.revision ?? graphRevision,
    home,
    graph_revision:
      String(home || 'project').toLowerCase() === 'project' ? graphRevision : undefined,
    ingest_ready: limits?.ingest_ready,
    bytes_estimate: limits?.bytes_estimate ?? cleanup?.bytes_estimate ?? gh.bytes_estimate,
    byte_pressure: limits?.byte_pressure ?? cleanup?.byte_pressure,
    spill_incomplete: limits?.spill_incomplete,
    node_count: limits?.node_count ?? gh.node_count,
    open_count: limits?.open_count ?? gh.open_count,
    bytes_contour_missing: limits?.bytes_contour_missing ?? gh.graph_limits?.bytes_contour_missing,
    reason_code: gh.reason_code,
    archivable_leaf_total_count: cleanup?.archivable_leaf_total_count,
    recommended_follow_up: data.recommended_follow_up,
  };
}

function planRecoveryScanSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  const candidates = Array.isArray(data.candidates) ? data.candidates : [];
  const engine = data.recovery_engine && typeof data.recovery_engine === 'object'
    ? data.recovery_engine
    : {};
  return {
    candidate_count: engine.candidate_count ?? candidates.length,
    stale_claim_count: engine.stale_claim_count ?? (Array.isArray(data.stale_claims) ? data.stale_claims.length : 0),
    wip_without_lease_count:
      engine.wip_without_lease_count ??
      (Array.isArray(data.wip_without_lease) ? data.wip_without_lease.length : 0),
    candidate_ids: candidates.slice(0, 5).map((r) => r?.node_id).filter(Boolean),
    next_action: data.next_action?.action ?? data.next_actions?.[0]?.action,
    next_node_id: data.next_action?.params?.node_id ?? data.next_actions?.[0]?.params?.node_id,
    timings_ms: data.timings_ms,
  };
}

function dataAccessCheckFieldSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  return pick(data, ['allowed', 'reason', 'field_path', 'permission', 'user_role', 'policy_source']);
}

function hostingQuotaBreakdownSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  const artifact = data.artifact && typeof data.artifact === 'object' ? data.artifact : {};
  return {
    success: data.success,
    cache_hit: data.cache_hit,
    source: data.source,
    used_gate: artifact.used_gate,
    used_live: artifact.used_live,
    limit: artifact.limit,
    pointer_issue_count: Array.isArray(data.release_pointer_issues)
      ? data.release_pointer_issues.length
      : 0,
    breakdown_timings_ms: data.breakdown_timings_ms,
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
  'system.ping': (data) =>
    pick(data, [
      'pong',
      'status',
      'mcp_async_worker_available',
      'mcp_async_worker_on_this_process',
      'mcp_async_dequeue_healthy',
      'recovery_count_1h',
      'postgres_recovery_generation',
      'last_recovery_trigger',
    ]),
  'system.ready': (data) => {
    const checks = data?.checks && typeof data.checks === 'object' ? data.checks : {};
    return {
      ready: data?.ready,
      draining: data?.draining,
      admission_open: data?.admission_open,
      git_sha: data?.git_sha,
      database: checks.database,
      mcp_hot_catalog_ready: checks.mcp_hot_catalog_ready,
      event_loop_lag_ms: data?.event_loop_lag_ms ?? checks.event_loop_lag_ms,
      event_loop_lag: checks.event_loop_lag,
      postgres_circuit_open: data?.postgres_circuit_open,
      recovery_count_1h: data?.recovery_count_1h,
      last_recovery_trigger: data?.last_recovery_trigger,
      traffic_ready: data?.traffic_ready,
    };
  },
  'hosting.demo_store.status': (data) =>
    pick(data, [
      'project_id',
      'listing_count',
      'marketplace_listing_count',
      'storefront_index_row_count',
      'ecs_global_count',
      'catalog_parity',
      'catalog_scope',
      'index_ready',
      'storefront_warming',
    ]),
  'projects.get_stats': (data) =>
    pick(data, ['project_id', 'users_count', 'users_count_basis', 'status']),
  'projects.get_projects': (data) => {
    const items = Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data?.projects)
        ? data.projects
        : [];
    const first = items[0] && typeof items[0] === 'object' ? items[0] : {};
    const groups =
      data?.groups_by_access_tier && typeof data.groups_by_access_tier === 'object'
        ? Object.fromEntries(
            Object.entries(data.groups_by_access_tier).map(([tier, rows]) => [
              tier,
              Array.isArray(rows) ? rows.length : 0,
            ]),
          )
        : undefined;
    return {
      count: data?.count ?? items.length,
      unique_count: data?.unique_count,
      total_projects: data?.total_projects,
      first_id: first.id ?? first.project_id,
      caller_role: first.caller_role ?? data?.execute_context_caller_role,
      access_tier: first.access_tier,
      groups_by_access_tier: groups,
    };
  },
  'wallets.balance': (data) => {
    const balances = Array.isArray(data?.balances) ? data.balances : [];
    return {
      balance_count: balances.length,
      balances: balances.slice(0, 5).map((row) =>
        pick(row && typeof row === 'object' ? row : {}, ['asset_id', 'amount', 'currency']),
      ),
    };
  },
  'payments.get_balance': (data) =>
    pick(data, [
      'balance',
      'available',
      'currency',
      'effective_project_id',
      'scope_source',
      'jwt_project_aligned',
      'success',
    ]),
  'bots.bus.inbox_operator_intake': inboxSummary,
  'bots.bus.inbox': (data) => inboxSummary(data),
  'bots.bus.reply': (data) =>
    pick(data, ['message_id', 'provider_message_id', 'conversation_id', 'dry_run']),
  'bots.bus.ask': (data) =>
    pick(data, ['message_id', 'provider_message_id', 'conversation_id', 'dry_run']),
  'bots.bus.send': (data) =>
    pick(data, ['message_id', 'job_id', 'conversation_id', 'dry_run']),
  'agents.work_next': workNextSummary,
  'agents.work_status': workStatusSummary,
  'hosting.demo.status': (data) =>
    pick(data, [
      'enabled',
      'state',
      'pool_depth',
      'target_depth',
      'heartbeat',
      'degraded_reason',
      'sandbox_project_id',
    ]),
  'rag.health': (data) =>
    pick(data, [
      'success',
      'health_status',
      'persistence_mode',
      'collections_count',
      'collections_ready',
      'total_chunks',
      'total_chunks_status',
      'integrity_check_status',
    ]),
  'script.profile': (data) =>
    pick(data, ['script_id', 'calls', 'errors', 'fuel', 'exists']),
  'script.list': (data) => ({
    count: data.count ?? (Array.isArray(data.items) ? data.items.length : 0),
    ids: Array.isArray(data.items)
      ? data.items.slice(0, 5).map((r) => r?.script_id ?? r?.id).filter(Boolean)
      : [],
  }),
  'discovery.search': (data) => ({
    query: data.query,
    total_matched: data.total_matched,
    top: Array.isArray(data.actions)
      ? data.actions.slice(0, 5).map((r) => r?.name ?? r?.action ?? r?.id).filter(Boolean)
      : [],
    ranking_mode: data.ranking_mode,
  }),
  'commerce.storefront.health': (data) =>
    pick(data, [
      'ready',
      'index_version',
      'row_count',
      'ecs_has_data',
      'ecs_global_count',
      'read_model',
    ]),
  'agents.plan_get': (data) => {
    const out = pick(data, [
      'revision',
      'content_hash',
      'home',
      'scope',
      'shape',
      'summary',
      'graph_empty_reason',
      'node_id',
    ]);
    const tasks = data?.task_list?.tasks;
    if (Array.isArray(tasks) && tasks.length > 0) {
      const flat = [];
      const walk = (rows) => {
        if (!Array.isArray(rows)) return;
        for (const task of rows) {
          if (!task || typeof task !== 'object') continue;
          flat.push(task);
          if (flat.length >= 32) return;
          walk(task.children);
          if (flat.length >= 32) return;
        }
      };
      walk(tasks);
      out.cards = flat.slice(0, 32).map((task) =>
        pick(task, [
          'id',
          'status',
          'title',
          'claimable',
          'defer_reason',
          'lease_until',
          'agent_id',
          'chunk_id',
          'prompt_stub',
          'body_fields_empty',
          'body_read_error',
        ]),
      );
    }
    return out;
  },
  'agents.plan_claim': (data) => {
    if (!data || typeof data !== 'object') return { raw: true };
    return pick(data, [
      'claimed',
      'revision',
      'new_revision',
      'previous_revision',
      'wip_full',
      'error_code',
      'blocked_reason',
      'ecosystem_slice_busy',
      'retry_after_ms',
      'skipped',
    ]);
  },
  'agents.plan_patch': (data) =>
    pick(data, [
      'revision',
      'revision_after',
      'new_revision',
      'previous_revision',
      'content_hash',
      'applied',
      'ops_applied',
      'plan_patch_skipped',
      'semantic_noop',
      'graph_omitted',
      'persisted',
      'idempotent',
    ]),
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
  'diagnostics.reports.batch_get': (data) => batchGetSummary(data),
  'diagnostics.report_list': (data) => {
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
  'agents.plan_cleanup_apply': planCleanupApplySummary,
  'agents.plan_archive_branch': planArchiveBranchSummary,
  'agents.plan_recovery_scan': planRecoveryScanSummary,
  'data_access.check_field': dataAccessCheckFieldSummary,
  'hosting.quota.breakdown': hostingQuotaBreakdownSummary,
  'agents.plan_prune_orphan_graph_storage': (data) =>
    pick(data, [
      'dry_run',
      'orphan_count',
      'would_delete',
      'live_file_id_count',
      'deleted_file_ids',
    ]),
  'agents.plan_storage_registry_compact': (data) =>
    pick(data, [
      'dry_run',
      'ok',
      'bytes_before',
      'bytes_after',
      'bytes_saved',
      'cards_reslimmed',
      'committed',
      'changed',
    ]),
  'hosting.git.status': hostingGitSummary,
  'hosting.journal.job_status': (data) =>
    pick(data, ['job_id', 'status', 'target', 'built_from_sha', 'error']),
  'discovery.job_status': (data) => {
    const out = pick(data, [
      'job_id',
      'status',
      'domain_status',
      'durable',
      'status_source',
      'cancel_requested',
    ]);
    const timings = data?.result?.timings;
    if (timings && typeof timings === 'object' && timings.queue_wait_ms !== undefined) {
      out.queue_wait_ms = timings.queue_wait_ms;
    }
    return out;
  },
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

function workStatusSummary(data) {
  if (!data || typeof data !== 'object') return { raw: true };
  const plan = data.plan_summary && typeof data.plan_summary === 'object' ? data.plan_summary : {};
  return {
    state: data.state,
    revision: data.revision ?? plan.revision,
    open_count: plan.open_count ?? data.open_count,
    execution_ready_leaves: plan.execution_ready_leaves,
    blocked: plan.blocked ?? plan.blocked_leaves,
    next_action: 'agents.work_next',
  };
}

function collapsedDataSummary(data, action) {
  if (!data || typeof data !== 'object') return { raw: true };
  const act = String(action || data._operator_step_action || '').trim();
  if (act && typeof BY_ACTION[act] === 'function') {
    return { kind: act, ...BY_ACTION[act](data) };
  }
  if (
    (typeof data.job_id === 'string' || typeof data.jobId === 'string') &&
    data.durable === true
  ) {
    return { kind: 'discovery.job_status', ...BY_ACTION['discovery.job_status'](data) };
  }
  if (
    data.diagnostics?.claim_readiness_sot === 'agents.work_next' ||
    typeof data.diagnostics?.summary_state_note === 'string'
  ) {
    return { kind: 'agents.work_status', ...workStatusSummary(data) };
  }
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
  if (data.collections_count !== undefined && data.persistence_mode !== undefined) {
    return { kind: 'rag.health', ...BY_ACTION['rag.health'](data) };
  }
  if (data.row_count !== undefined && data.read_model !== undefined) {
    return { kind: 'commerce.storefront.health', ...BY_ACTION['commerce.storefront.health'](data) };
  }
  if (Array.isArray(data.items) && data.visibility_plane !== undefined) {
    return { kind: 'script.list', ...BY_ACTION['script.list'](data) };
  }
  if (data.script_id !== undefined && data.hot_lines !== undefined) {
    return { kind: 'script.profile', ...BY_ACTION['script.profile'](data) };
  }
  if (Array.isArray(data.actions) && data.total_matched !== undefined) {
    return { kind: 'discovery.search', ...BY_ACTION['discovery.search'](data) };
  }
  if (data.pool_depth !== undefined && data.target_depth !== undefined) {
    return {
      kind: 'hosting.demo.status',
      ...pick(data, [
        'enabled',
        'state',
        'pool_depth',
        'target_depth',
        'heartbeat',
        'degraded_reason',
        'sandbox_project_id',
      ]),
    };
  }
  if (
    data.packet ||
    data.hydrate_contract !== undefined ||
    data.claim_allowed !== undefined ||
    data.termination_kind !== undefined ||
    ['actionable', 'blocked', 'waiting', 'idle'].includes(String(data.state || ''))
  ) {
    return { kind: 'agents.work_next', ...workNextSummary(data) };
  }
  if (
    data.live_file_id_count !== undefined ||
    Array.isArray(data.orphan_candidates) ||
    data.would_delete !== undefined
  ) {
    return {
      kind: 'agents.plan_prune_orphan_graph_storage',
      ...pick(data, [
        'dry_run',
        'orphan_count',
        'would_delete',
        'live_file_id_count',
        'deleted_file_ids',
      ]),
    };
  }
  if (data.bytes_before !== undefined && data.cards_reslimmed !== undefined) {
    return {
      kind: 'agents.plan_storage_registry_compact',
      ...pick(data, [
        'dry_run',
        'ok',
        'bytes_before',
        'bytes_after',
        'bytes_saved',
        'cards_reslimmed',
        'committed',
        'changed',
      ]),
    };
  }
  if (data.orphan_count !== undefined) {
    return { kind: 'diagnostics.backlog', ...backlogSummary(data) };
  }
  if (data.pong !== undefined) {
    return { kind: 'system.ping', ...BY_ACTION['system.ping'](data) };
  }
  if (data.ready !== undefined && data.checks && typeof data.checks === 'object') {
    return { kind: 'system.ready', ...BY_ACTION['system.ready'](data) };
  }
  if (data.catalog_parity !== undefined && data.listing_count !== undefined) {
    return { kind: 'hosting.demo_store.status', ...BY_ACTION['hosting.demo_store.status'](data) };
  }
  if (data.users_count !== undefined && data.users_count_basis !== undefined) {
    return { kind: 'projects.get_stats', ...BY_ACTION['projects.get_stats'](data) };
  }
  if (
    data.groups_by_access_tier !== undefined &&
    (Array.isArray(data.projects) || Array.isArray(data.items))
  ) {
    return { kind: 'projects.get_projects', ...BY_ACTION['projects.get_projects'](data) };
  }
  if (Array.isArray(data.balances)) {
    return { kind: 'wallets.balance', ...BY_ACTION['wallets.balance'](data) };
  }
  if (data.balance !== undefined && data.wallet_id !== undefined) {
    return { kind: 'payments.get_balance', ...BY_ACTION['payments.get_balance'](data) };
  }
  if (
    data.compact_envelope &&
    typeof data.compact_envelope === 'object' &&
    (!Array.isArray(data.conversations) || data.conversations.length === 0)
  ) {
    return { kind: 'bots.bus.inbox', ...inboxSummary(data) };
  }
  if (typeof data.poll_status === 'string' && Array.isArray(data.by_handle)) {
    return { kind: 'bots.bus.inbox_operator_intake', ...inboxSummary(data) };
  }
  if (
    data.graph_health !== undefined ||
    data.scan_profile === 'graph_health' ||
    data.scan_profile === 'graph_health_lite' ||
    data.scan_profile === 'graph_health_meta' ||
    (data.plan_graph && typeof data.plan_graph === 'object' && data.plan_graph.graph_limits)
  ) {
    return { kind: 'agents.graph_health', ...graphHealthSummary(data) };
  }
  if (data.cleanup_preview && typeof data.cleanup_preview === 'object') {
    if (data.dry_run === false || Array.isArray(data.archive_ids)) {
      return { kind: 'agents.plan_cleanup_apply', ...planCleanupApplySummary(data) };
    }
    return { kind: 'agents.plan_cleanup_preview', ...planCleanupPreviewSummary(data) };
  }
  if (data.root_id !== undefined && data.eligible !== undefined) {
    return { kind: 'agents.plan_archive_branch', ...planArchiveBranchSummary(data) };
  }
  if (Array.isArray(data.candidates) && data.recovery_engine !== undefined) {
    return { kind: 'agents.plan_recovery_scan', ...planRecoveryScanSummary(data) };
  }
  if (data.allowed !== undefined && data.field_path !== undefined) {
    return { kind: 'data_access.check_field', ...dataAccessCheckFieldSummary(data) };
  }
  if (data.breakdown_timings_ms !== undefined || data.release_pointer_issues !== undefined) {
    return { kind: 'hosting.quota.breakdown', ...hostingQuotaBreakdownSummary(data) };
  }
  if (data.healed !== undefined && data.bytes_saved !== undefined) {
    return { kind: 'agents.plan_heal_leaf', ...planHealLeafSummary(data) };
  }
  if (Array.isArray(data.reports)) {
    if (
      act === 'diagnostics.reports.batch_get' ||
      data.truncated === true ||
      Array.isArray(data.omitted_report_ids)
    ) {
      return { kind: 'diagnostics.reports.batch_get', ...batchGetSummary(data) };
    }
    return {
      kind: 'diagnostics.report_list',
      count: data.count ?? data.reports.length,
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
  const envelopeData = executeResponse?.data;
  // ``discovery.job_status`` stores the execute batch under ``data.steps``.
  // Those inner rows are the job result, not the MCP batch.
  const jobStatusEnvelope =
    envelopeData &&
    typeof envelopeData === 'object' &&
    (typeof envelopeData.job_id === 'string' || typeof envelopeData.jobId === 'string');
  const steps = jobStatusEnvelope
    ? Array.isArray(executeResponse?.steps)
      ? executeResponse.steps
      : []
    : (executeResponse?.data?.steps ?? executeResponse?.steps ?? []);
  const wgPartial = workGraphHonestPartial(executeResponse);
  const intakePartial = batchHonestPartial(executeResponse, steps);
  const envelopeOk =
    (executeResponse?.ok !== false || intakePartial) &&
    executeResponse?.success !== false &&
    (!executeResponse?.partial_success || wgPartial || intakePartial);

  if (!steps || steps.length === 0) {
    if (envelopeOk) {
      const data = executeResponse?.data;
      if (
        data &&
        typeof data === 'object' &&
        (jobStatusEnvelope || !Array.isArray(data.steps))
      ) {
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
          summary: collapsedDataSummary(
            dataForSummary,
            executeResponse?._operator_step_action,
          ),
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
          summary: collapsedDataSummary(stepPayload, single?.action),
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
          summary: collapsedDataSummary(data, executeResponse?._operator_step_action),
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
    const failPayload = executeResponse?.data;
    if (failPayload && typeof failPayload === 'object' && failPayload.retryable === true) {
      row.retryable = true;
    }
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
      const failData = stepData(step);
      const row = {
        ...base,
        error_code: step.error_code,
        error: compactErrorText(step.error_message || step.error).slice(0, 240) ||
          compactErrorText(step.error),
      };
      if (failData?.retryable === true) {
        row.retryable = true;
      }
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