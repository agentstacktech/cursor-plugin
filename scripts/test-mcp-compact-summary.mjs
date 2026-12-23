import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compactExecuteSummary,
  stepResultData,
} from './lib/mcpCompactSummary.mjs';

test('compactExecuteSummary shrinks work_next step', () => {
  const raw = {
    ok: true,
    steps: [
      {
        id: 'wg',
        action: 'agents.work_next',
        status: 'success',
        result: {
          data: {
            state: 'waiting',
            fleet_skipped: true,
            packet: { next_action: { action: 'agents.plan_get' } },
            huge_blob: 'x'.repeat(5000),
          },
        },
      },
    ],
  };
  const c = compactExecuteSummary(raw, { full: false });
  assert.equal(c.ok, true);
  assert.equal(c.steps[0].summary.state, 'waiting');
  assert.equal(c.steps[0].summary.fleet_skipped, true);
  assert.equal(c.steps[0].summary.next_action, 'agents.plan_get');
  assert.equal(JSON.stringify(c).length < JSON.stringify(raw).length, true);
});

test('system.ping compact summary keeps dequeue and recovery fields', () => {
  const raw = {
    ok: true,
    data: {
      pong: true,
      status: 'ok',
      mcp_async_worker_available: true,
      mcp_async_worker_on_this_process: false,
      mcp_async_dequeue_healthy: null,
      recovery_count_1h: 4,
      postgres_recovery_generation: 8,
      last_recovery_trigger: 'connection_closed',
      resilience: { huge: true },
    },
  };
  const c = compactExecuteSummary(raw, { full: false });
  assert.equal(c.summary.pong, true);
  assert.equal(c.summary.mcp_async_dequeue_healthy, null);
  assert.equal(c.summary.recovery_count_1h, 4);
  assert.equal(c.summary.resilience, undefined);
});

test('inbox compact summary keeps unacked totals', () => {
  const raw = {
    ok: true,
    data: {
      poll_status: 'complete',
      unacked_inbound_count_complete: true,
      unacked_inbound_total: 18,
      by_handle: [
        { handle: 'cursor-ops', ok: true, unacked_inbound: 8 },
        { handle: 'cursor-deploy', ok: true, unacked_inbound: 10 },
      ],
    },
  };
  const c = compactExecuteSummary(raw, { full: false });
  assert.equal(c.summary.total_unacked, 18);
  assert.equal(c.summary.by_handle[0].unacked, 8);
  assert.equal(c.summary.by_handle[1].unacked, 10);

  const batched = compactExecuteSummary(
    {
      ok: true,
      steps: [
        {
          id: 'inbox',
          action: 'bots.bus.inbox_operator_intake',
          status: 'success',
          result: { data: raw.data },
        },
      ],
    },
    { full: false },
  );
  assert.equal(batched.steps[0].summary.total_unacked, 18);
  assert.equal(batched.steps[0].summary.by_handle[0].unacked, 8);
});

test('inbox compact summary keeps ack targets without bodies', () => {
  const raw = {
    ok: true,
    data: {
      poll_status: 'complete',
      unacked_inbound_count_complete: true,
      unacked_inbound_total: 1,
      by_handle: [{ handle: 'cursor-ops', ok: true, unacked_inbound: 1 }],
      ack_targets_complete: true,
      ack_targets: [
        {
          conversation_id: 'agentbus:cursor-ops',
          message_id: 'mid-1',
          handle: 'cursor-ops',
          provider_message_id: 'prov-1',
          text: 'should drop',
        },
      ],
      conversations: [{ messages: [{ text: 'secret' }] }],
    },
  };
  const c = compactExecuteSummary(raw, { full: false });
  assert.equal(c.summary.ack_targets[0].message_id, 'mid-1');
  assert.equal(c.summary.ack_targets[0].text, undefined);
  assert.equal(c.summary.ack_targets_complete, true);
  assert.equal(c.summary.conversations, undefined);
});

test('full mode returns raw envelope', () => {
  const raw = { ok: true, steps: [] };
  assert.deepEqual(compactExecuteSummary(raw, { full: true }), raw);
});

test('failed step error object prints message not [object Object]', () => {
  const c = compactExecuteSummary(
    {
      ok: false,
      partial_success: true,
      steps: [
        {
          id: 'reports',
          action: 'diagnostics.reports.backlog_summary',
          status: 'error',
          error_code: 'execution_error',
          error_message: {
            code: 'execution_error',
            message:
              "stamp_backlog_open_manifest_census() got an unexpected keyword argument 'manifest_revision'",
          },
        },
      ],
    },
    { full: false },
  );
  assert.equal(c.steps[0].ok, false);
  assert.match(
    String(c.steps[0].error),
    /unexpected keyword argument 'manifest_revision'/,
  );
});

test('client_timeout step includes retry_hint', () => {
  const c = compactExecuteSummary(
    {
      ok: false,
      partial_success: true,
      steps: [
        {
          id: 'wg',
          action: 'agents.work_next',
          status: 'error',
          error_code: 'client_timeout',
          error_message: 'HTTP fetch aborted',
        },
      ],
    },
    { full: false },
  );
  assert.match(c.steps[0].retry_hint, /mcp:exec/);
  assert.match(c.steps[0].retry_hint, /agents\.work_next/);
});

test('collapsed single-step execute (no steps array)', () => {
  const raw = {
    ok: true,
    data: {
      detail: 'compact',
      state: 'waiting',
      profile: { user_id: 1, auth_surface: { session_ready: true } },
    },
  };
  const c = compactExecuteSummary(raw, { full: false });
  assert.equal(c.ok, true);
  assert.equal(c.collapsed, true);
  assert.equal(c.summary.session_ready, true);
});

test('collapsed plan_heal_leaf compact keeps bytes_saved/healed', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        dry_run: true,
        healed: true,
        mode: 'migrate_archive_pages',
        bytes_before: 510045,
        bytes_after: 461564,
        bytes_saved: 48481,
        serialized_write_blocked: false,
        ingest_ready: true,
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'agents.plan_heal_leaf');
  assert.equal(c.summary.bytes_saved, 48481);
  assert.equal(c.summary.healed, true);
});

test('plan_heal_leaf compact keeps bytes_saved/healed', () => {
  const raw = {
    ok: true,
    steps: [
      {
        id: 'heal',
        action: 'agents.plan_heal_leaf',
        status: 'success',
        result: {
          data: {
            dry_run: false,
            healed: true,
            bytes_before: 515786,
            bytes_after: 448517,
            bytes_saved: 67269,
            revision: 3045,
            huge_nested: { spill: 'x'.repeat(4000) },
          },
        },
      },
    ],
  };
  const c = compactExecuteSummary(raw, { full: false });
  const s = c.steps[0].summary;
  assert.equal(s.healed, true);
  assert.equal(s.bytes_saved, 67269);
  assert.equal(s.bytes_before, 515786);
  assert.equal(JSON.stringify(c).includes('huge_nested'), false);
});

test('collapsed plan_patch is not mistaken for work_next', () => {
  const raw = {
    ok: true,
    data: {
      revision: 1677,
      applied: true,
      ops_applied: 5,
      content_hash: 'abc',
      changed: [{ id: 'rpt-x', status: 'completed' }],
    },
  };
  const c = compactExecuteSummary(raw, { full: false });
  assert.equal(c.collapsed, true);
  assert.equal(c.summary.kind, 'agents.plan_patch');
  assert.equal(c.summary.revision, 1677);
  assert.equal(c.summary.applied, true);
  assert.equal(c.summary.state, undefined);
});

test('stepResultData merges hoisted backlog fields when step result is null', () => {
  const data = stepResultData({
    action: 'diagnostics.reports.backlog_summary',
    status: 'success',
    result: null,
    orphan_count: 2,
    open_count: 186,
  });
  assert.equal(data.orphan_count, 2);
  assert.equal(data.open_count, 186);
});

test('graph_health compact surfaces ingest and byte pressure', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        health_ok: false,
        finding_count: 3,
        scan_profile: 'graph_health',
        cleanup_preview: { archivable_leaf_total_count: 59 },
        graph_limits: { ingest_ready: false, bytes_estimate: 478038, byte_pressure: true },
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'agents.graph_health');
  assert.equal(c.summary.ingest_ready, false);
  assert.equal(c.summary.bytes_estimate, 478038);
  assert.equal(c.summary.archivable_leaf_total_count, 59);
});

test('graph_health compact reads plan_graph.graph_limits', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        health_ok: false,
        finding_count: 1,
        plan_graph: {
          revision: 12,
          graph_limits: {
            bytes_estimate: 510000,
            node_count: 40,
            open_count: 7,
            bytes_contour_missing: false,
          },
        },
      },
    },
    { full: false },
  );
  assert.equal(c.summary.bytes_estimate, 510000);
  assert.equal(c.summary.node_count, 40);
  assert.equal(c.summary.open_count, 7);
});

test('graph_health compact includes home and graph_revision for project home', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        home: 'project',
        graph_revision: 3470,
        health_ok: true,
        finding_count: 0,
        graph_health: { revision: 3470 },
      },
    },
    { full: false },
  );
  assert.equal(c.summary.home, 'project');
  assert.equal(c.summary.graph_revision, 3470);
});

test('inbox compact envelope when conversations empty but index unacked', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        conversations: [],
        compact_envelope: {
          total_unacked: 2,
          first_message_preview: 'hello from bus',
        },
      },
    },
    { full: false },
  );
  assert.equal(c.summary.total_unacked, 2);
  assert.equal(c.summary.first_message_preview, 'hello from bus');
});

test('graph_health compact surfaces lite false-green markers', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        health_ok: true,
        finding_count: 0,
        revision: 3066,
        graph_health: {
          revision: 3066,
          reason_code: 'plan_graph_bytes_contour_missing',
          graph_limits: {
            bytes_estimate: 0,
            bytes_contour_missing: true,
            node_count: 276,
            open_count: 51,
          },
        },
        graph_limits: {
          bytes_estimate: 0,
          bytes_contour_missing: true,
          node_count: 276,
          open_count: 51,
        },
      },
    },
    { full: false },
  );
  assert.equal(c.summary.revision, 3066);
  assert.equal(c.summary.open_count, 51);
  assert.equal(c.summary.bytes_contour_missing, true);
  assert.equal(c.summary.reason_code, 'plan_graph_bytes_contour_missing');
});

test('prune dry_run compact is not mistaken for reports backlog', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        dry_run: true,
        live_file_id_count: 530,
        orphan_candidates: [],
        orphan_count: 0,
        would_delete: 0,
        project_id: 1,
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'agents.plan_prune_orphan_graph_storage');
  assert.equal(c.summary.orphan_count, 0);
  assert.equal(c.summary.live_file_id_count, 530);
  assert.equal(c.summary.would_delete, 0);
});

test('archive_branch compact keeps eligible and archive_count', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        root_id: 'hub',
        eligible: true,
        archive_count: 12,
        blocked_node_count: 0,
        live_child_count: 0,
        bytes_saved_estimate: 1922,
        dry_run: true,
        archive_ids: ['hub', 'leaf'],
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'agents.plan_archive_branch');
  assert.equal(c.summary.eligible, true);
  assert.equal(c.summary.archive_count, 12);
  assert.equal(c.summary.blocked_node_count, 0);
});

test('cleanup_preview compact surfaces archivable leaf totals', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        home: 'project',
        project_id: 1,
        cleanup_preview: {
          archivable_leaf_total_count: 191,
          eligible_branch_count: 8,
          bytes_estimate: 510045,
          byte_pressure: true,
          ingest_ready: false,
        },
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'agents.plan_cleanup_preview');
  assert.equal(c.summary.archivable_leaf_total_count, 191);
  assert.equal(c.summary.archivable_branch_count, 8);
  assert.equal(c.summary.ingest_ready, false);
});

test('ingest_orphans dry_run compact includes orphan_count_source', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      steps: [
        {
          id: 'ingest',
          action: 'diagnostics.reports.ingest_orphans',
          status: 'success',
          result: {
            dry_run: true,
            orphan_count: 4,
            orphan_ingestable_count: 4,
            orphan_count_source: 'backlog_audit',
            ingest_ready: true,
            count: 4,
          },
        },
      ],
    },
    { full: false },
  );
  const s = c.steps[0].summary;
  assert.equal(s.orphan_count, 4);
  assert.equal(s.orphan_count_source, 'backlog_audit');
  assert.equal(s.ingest_ready, true);
  assert.equal(s.dry_run, true);
});

test('backlog_summary compact hoists manifest supplement fields', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      steps: [
        {
          id: 'backlog',
          action: 'diagnostics.reports.backlog_summary',
          status: 'success',
          result: {
            orphan_count: 4,
            orphan_count_full_audit_slice: 0,
            manifest_orphan_count: 4,
            orphan_count_source: 'manifest_supplement',
            cache_meta: { hit: true },
          },
        },
      ],
    },
    { full: false },
  );
  const s = c.steps[0].summary;
  assert.equal(s.orphan_count_source, 'manifest_supplement');
  assert.equal(s.manifest_orphan_count, 4);
  assert.equal(s.cache_hit, true);
});

test('collapsed ingest_orphans single payload uses diagnostics.backlog kind', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        dry_run: true,
        orphan_count: 4,
        orphan_count_source: 'manifest_only',
        ingest_ready: true,
      },
    },
    { full: false },
  );
  assert.equal(c.collapsed, true);
  assert.equal(c.summary.kind, 'diagnostics.backlog');
  assert.equal(c.summary.orphan_count_source, 'manifest_only');
});

test('compactExecuteSummary reads backlog from hoisted root counters', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: null,
      orphan_count: 4,
      open_count: 52,
      link_rate: 0.92,
    },
    { full: false },
  );
  assert.equal(c.collapsed, true);
  assert.equal(c.summary.kind, 'diagnostics.backlog');
  assert.equal(c.summary.orphan_count, 4);
  assert.equal(c.summary.open_count, 52);
});

test('collapsed mcp_error server_busy surfaces retry_hint', () => {
  const c = compactExecuteSummary(
    {
      ok: false,
      error: { code: 'mcp_error', message: 'server_busy', retryable: false },
      _operator_step_action: 'agents.plan_patch',
    },
    { full: false },
  );
  assert.equal(c.collapsed, true);
  assert.match(c.retry_hint, /system\.ping/);
});

test('intake batch partial_success with all steps ok stays ok true', () => {
  const c = compactExecuteSummary(
    {
      ok: false,
      success: true,
      partial_success: true,
      data: {
        steps: [
          { id: 'plan', action: 'agents.plan_get', status: 'success' },
          { id: 'wg', action: 'agents.work_next', status: 'success' },
        ],
      },
      summary: { total: 2, succeeded: 2, failed: 0 },
    },
    { full: false },
  );
  assert.equal(c.ok, true);
  assert.equal(c.summary.total, 2);
  assert.equal(c.steps.length, 2);
});

test('work_next blocked provision compact surfaces node and recovery', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      partial_success: true,
      data: {
        state: 'blocked',
        blocked_reason_code: 'provision_required',
        blocked_node_id: 'pl-67cfed55eec0',
        node_id: 'pl-67cfed55eec0',
        recovery_actions: [
          {
            action: 'agents.create_from_template',
            params: { project_id: 1, node_id: 'pl-67cfed55eec0' },
          },
        ],
        next_action: {
          action: 'agents.create_from_template',
          reason: 'provision_required',
        },
      },
    },
    { full: false },
  );
  assert.equal(c.summary.state, 'blocked');
  assert.equal(c.summary.blocked_reason_code, 'provision_required');
  assert.equal(c.summary.node_id, 'pl-67cfed55eec0');
  assert.equal(c.summary.next_action, 'agents.create_from_template');
  assert.equal(c.summary.recovery_actions?.length, 1);
});

test('work_next compact surfaces blocked_work and root next_actions', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      partial_success: true,
      next_actions: [
        {
          action: 'agents.create_from_template',
          reason: 'provision_required',
          params: { project_id: 1, node_id: 'pl-metrics' },
        },
      ],
      data: {
        state: 'blocked',
        next_work: null,
        blocked_work: [
          {
            node_id: 'pl-metrics',
            reason_code: 'provision_required',
            blocked_reason: 'provision_required',
          },
        ],
      },
    },
    { full: false },
  );
  assert.equal(c.summary.state, 'blocked');
  assert.equal(c.summary.node_id, 'pl-metrics');
  assert.equal(c.summary.blocked_reason_code, 'provision_required');
  assert.equal(c.summary.next_action, 'agents.create_from_template');
});

test('work_next recovery reason wins over blocked_work head (planning vs provision)', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      partial_success: true,
      next_actions: [
        {
          action: 'agents.plan_propose',
          reason: 'planning_blocked',
          params: { project_id: 1, mode: 'decompose_node', node_id: 'ch-setup' },
        },
      ],
      data: {
        state: 'blocked',
        reason: 'planning_blocked',
        recovery: {
          reason: 'planning_blocked',
          target_node_id: 'ch-setup',
          recommended_mode: 'decompose',
        },
        blocked_work: [
          {
            node_id: 'pl-legacy',
            reason_code: 'provision_required',
            blocked_reason: 'provision_required',
          },
        ],
      },
    },
    { full: false },
  );
  assert.equal(c.summary.blocked_reason_code, 'planning_blocked');
  assert.equal(c.summary.blocked_node_id, 'ch-setup');
  assert.equal(c.summary.next_action, 'agents.plan_propose');
});

test('reconcile dry_run compact tolerates null candidate rows', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        dry_run: true,
        apply_action: 'agents.plan_patch',
        count: 2,
        candidates: [null, { node_id: 'pl-ok' }],
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'diagnostics.reconcile_resolved');
  assert.deepEqual(c.summary.candidate_node_ids, ['pl-ok']);
});

test('agents.gates compact surfaces all_passed and failed gate names', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        steps: [
          {
            id: 'gates',
            action: 'agents.gates',
            status: 'success',
            result: {
              data: {
                all_passed: false,
                gates: [
                  { name: 'schema', passed: true },
                  { name: 'lifecycle', passed: false, detail: 'draft_not_promotable' },
                ],
                recovery_hint: 'Run agents.gates',
              },
            },
          },
        ],
      },
    },
    { full: false },
  );
  assert.equal(c.steps[0].summary.all_passed, false);
  assert.deepEqual(c.steps[0].summary.failed_gates, ['lifecycle']);
});

test('work_next compact tolerates null next_work (JS typeof null)', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        state: 'blocked',
        blocked_reason_code: 'provision_required',
        node_id: 'pl-null-next-work',
        packet: {
          state: 'blocked',
          next_work: null,
          next_action: { action: 'agents.create_from_template' },
        },
      },
    },
    { full: false },
  );
  assert.equal(c.summary.node_id, 'pl-null-next-work');
  assert.equal(c.summary.next_action, 'agents.create_from_template');
});

test('work_next terminal partial_success compact stays ok true', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      partial_success: true,
      recovery_hint: 'pick another node',
      data: {
        state: 'blocked',
        termination_kind: 'platform_terminal',
        packet: { next_action: { action: 'agents.work_next', reason: 'terminal' } },
      },
    },
    { full: false },
  );
  assert.equal(c.ok, true);
  assert.equal(c.partial_success, true);
  assert.equal(c.summary.kind, 'agents.work_next');
  assert.equal(c.summary.state, 'blocked');
  assert.equal(c.summary.next_action, 'agents.work_next');
});

test('scheduler.list_tasks compact surfaces count and readiness', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      steps: [
        {
          id: 'sched',
          action: 'scheduler.list_tasks',
          status: 'success',
          result: {
            count: 3,
            total: 3,
            readiness: 'ready',
            effective_scope: { env_uuid: 'prod' },
          },
        },
      ],
    },
    { full: false },
  );
  assert.equal(c.ok, true);
  assert.equal(c.steps[0].summary.count, 3);
  assert.equal(c.steps[0].summary.readiness, 'ready');
});

test('diagnostics.reports.batch_get compact keeps status histogram', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      _operator_step_action: 'diagnostics.reports.batch_get',
      data: {
        count: 3,
        reports: [
          { report_id: 'rpt_open', status: 'open' },
          { report_id: 'rpt_done', status: 'resolved' },
          { report_id: 'rpt_gone', not_found: true },
        ],
        truncated: true,
        requested_count: 5,
        omitted_report_ids: ['rpt_x', 'rpt_y'],
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'diagnostics.reports.batch_get');
  assert.equal(c.summary.open_count, 1);
  assert.deepEqual(c.summary.open_report_ids, ['rpt_open']);
  assert.equal(c.summary.resolved_count, 1);
  assert.equal(c.summary.not_found_count, 1);
  assert.equal(c.summary.truncated, true);
  assert.deepEqual(c.summary.omitted_report_ids, ['rpt_x', 'rpt_y']);
});

test('diagnostics.report_list compact surfaces count and top ids', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        count: 2,
        reports: [
          { report_id: 'rpt_a', severity: 's1', status: 'open' },
          { report_id: 'rpt_b', severity: 's2', status: 'open' },
        ],
      },
    },
    { full: false },
  );
  assert.equal(c.collapsed, true);
  assert.equal(c.summary.count, 2);
  assert.deepEqual(c.summary.top_report_ids, ['rpt_a', 'rpt_b']);
});

test('diagnostics.report_list compact counts rows when count omitted', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        reports: [
          { report_id: 'rpt_a', severity: 's1', status: 'open' },
          { report_id: 'rpt_b', severity: 's2', status: 'open' },
        ],
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'diagnostics.report_list');
  assert.equal(c.summary.count, 2);
});

test('agents.work_status compact is not labeled work_next', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      _operator_step_action: 'agents.work_status',
      data: {
        state: 'actionable',
        revision: 12,
        plan_summary: { open_count: 4, execution_ready_leaves: 1, blocked: 0, revision: 12 },
        diagnostics: {
          claim_readiness_sot: 'agents.work_next',
          summary_state_note: 'structural rollup only',
        },
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'agents.work_status');
  assert.equal(c.summary.open_count, 4);
  assert.equal(c.summary.next_action, 'agents.work_next');
});

test('multi-step batch compact includes summary.total', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      summary: { total: 2, succeeded: 2, failed: 0, skipped: 0 },
      data: {
        steps: [
          {
            id: 'a',
            action: 'agents.plan_cleanup_preview',
            status: 'success',
            result: {
              data: {
                cleanup_preview: {
                  bytes_estimate: 100,
                  archivable_leaf_total_count: 3,
                },
              },
            },
          },
          {
            id: 'b',
            action: 'diagnostics.reports.backlog_summary',
            status: 'success',
            result: { orphan_count: 0, open_count: 10, graph_revision: 1 },
          },
        ],
      },
    },
    { full: false },
  );
  assert.equal(c.summary.total, 2);
  assert.equal(c.steps.length, 2);
  assert.equal(c.steps[0].summary.bytes_estimate, 100);
  assert.equal(c.steps[1].summary.open_count, 10);
});

test('recovery_scan compact keeps candidate ids and next action', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        candidates: [
          { node_id: 'an-e6cad2cc8748', reason: 'verification_failed' },
          { node_id: 'pl-42df309d5c29', reason: 'verification_failed' },
        ],
        stale_claims: [],
        wip_without_lease: [],
        recovery_engine: { candidate_count: 2, stale_claim_count: 0 },
        next_action: {
          action: 'agents.plan_propose',
          params: { node_id: 'an-e6cad2cc8748' },
        },
        timings_ms: { graph_load_ms: 12, scan_total_ms: 18, slo_budget_ms: 800 },
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'agents.plan_recovery_scan');
  assert.equal(c.summary.candidate_count, 2);
  assert.deepEqual(c.summary.candidate_ids, ['an-e6cad2cc8748', 'pl-42df309d5c29']);
  assert.equal(c.summary.next_action, 'agents.plan_propose');
  assert.equal(c.summary.timings_ms.scan_total_ms, 18);
});

test('demo status compact is not classified as work_next', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        success: true,
        enabled: true,
        state: 'healthy',
        pool_depth: 4,
        target_depth: 4,
        heartbeat: 'ok',
        sandbox_project_id: 12,
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'hosting.demo.status');
  assert.equal(c.summary.pool_depth, 4);
  assert.equal(c.summary.state, 'healthy');
});

test('check_field compact keeps allowed and reason', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        allowed: false,
        reason: 'explicit_deny',
        field_path: 'orders.profit_margin',
        permission: 'write',
        user_role: 'viewer',
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'data_access.check_field');
  assert.equal(c.summary.allowed, false);
  assert.equal(c.summary.reason, 'explicit_deny');
});

test('wallets.balance compact keeps balance rows', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        balances: [
          { asset_id: 'agUSD', amount: 12 },
          { asset_id: 'AGNT', amount: 3 },
        ],
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'wallets.balance');
  assert.equal(c.summary.balance_count, 2);
  assert.equal(c.summary.balances[0].asset_id, 'agUSD');
});

test('system.ready compact keeps ready, catalog, and recovery fields', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        ready: true,
        draining: false,
        admission_open: true,
        git_sha: '40f9b735-dirty',
        checks: {
          database: 'ready',
          mcp_hot_catalog_ready: 'complete',
          event_loop_lag: 'ok',
          event_loop_lag_ms: 0.6,
        },
        event_loop_lag_ms: 0.6,
        postgres_circuit_open: false,
        recovery_count_1h: 2,
        last_recovery_trigger: 'connection_closed:InterfaceError',
        traffic_ready: true,
        platform_deferred_routers_mounted: ['crm'],
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'system.ready');
  assert.equal(c.summary.ready, true);
  assert.equal(c.summary.mcp_hot_catalog_ready, 'complete');
  assert.equal(c.summary.recovery_count_1h, 2);
});

test('scoped plan_get compact keeps card claim and body honesty', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        revision: 12,
        content_hash: 'abc',
        home: 'project',
        scope: 'project',
        task_list: {
          tasks: [
            {
              id: 'arch-react-scaffold',
              status: 'ready',
              title: 'React',
              claimable: false,
              defer_reason: 'deferred_w7_router_diet',
              chunk_id: 'fac7479bdd2c7c5b',
              body_fields_empty: true,
              prompt: 'drop-me',
            },
          ],
        },
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'agents.plan_get');
  assert.equal(c.summary.cards[0].id, 'arch-react-scaffold');
  assert.equal(c.summary.cards[0].defer_reason, 'deferred_w7_router_diet');
  assert.equal(c.summary.cards[0].body_fields_empty, true);
  assert.equal(c.summary.cards[0].prompt, undefined);
});

test('unscoped plan_get compact flattens nested cards past the first roots', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        revision: 22,
        home: 'project',
        scope: 'project',
        task_list: {
          tasks: [
            {
              id: 'arch-mcp-platform',
              status: 'pending',
              title: 'MCP',
              claimable: false,
              children: [
                {
                  id: 'arch-react-scaffold',
                  status: 'ready',
                  title: 'React',
                  claimable: false,
                  defer_reason: 'deferred_w7_router_diet',
                },
              ],
            },
          ],
        },
      },
    },
    { full: false },
  );
  assert.equal(c.summary.cards.length, 2);
  assert.equal(c.summary.cards[1].id, 'arch-react-scaffold');
  assert.equal(c.summary.cards[1].defer_reason, 'deferred_w7_router_diet');
});

test('discovery.job_status compact keeps job receipt, not inner ping steps', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        job_id: 'mcp-1-1-replay',
        status: 'completed',
        durable: true,
        status_source: 'durable',
        result: {
          timings: { queue_wait_ms: 12.5 },
          steps: [{ id: 's1', action: 'system.ping', status: 'success' }],
        },
        steps: [{ id: 's1', action: 'system.ping', status: 'success', ok: true }],
      },
    },
    { full: false },
  );
  assert.equal(c.collapsed, true);
  assert.equal(c.summary.kind, 'discovery.job_status');
  assert.equal(c.summary.job_id, 'mcp-1-1-replay');
  assert.equal(c.summary.status, 'completed');
  assert.equal(c.summary.queue_wait_ms, 12.5);
  assert.equal(c.steps, undefined);
});

test('demo store status compact keeps catalog parity counts', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        success: true,
        project_id: 2,
        listing_count: 3,
        marketplace_listing_count: 3,
        storefront_index_row_count: 3,
        ecs_global_count: 3,
        catalog_parity: true,
        catalog_scope: 'project',
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'hosting.demo_store.status');
  assert.equal(c.summary.listing_count, 3);
  assert.equal(c.summary.catalog_parity, true);
  assert.equal(c.summary.ecs_global_count, 3);
});

test('projects.get_stats compact keeps users_count basis', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        project_id: 1,
        users_count: 905,
        users_count_basis: 'non_blank_member_rows',
        status: 'ok',
        timestamp: '2026-12-19T10:00:00Z',
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'projects.get_stats');
  assert.equal(c.summary.users_count, 905);
  assert.equal(c.summary.users_count_basis, 'non_blank_member_rows');
});

test('projects.get_projects compact keeps access_tier and counts', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        success: true,
        projects: [
          {
            id: 1,
            caller_role: 'owner',
            access_tier: 'owner',
          },
        ],
        items: [
          {
            id: 1,
            caller_role: 'owner',
            access_tier: 'owner',
          },
        ],
        count: 1,
        unique_count: 1007,
        total_projects: 1007,
        groups_by_access_tier: { owner: [{ id: 1 }], admin: [], member: [] },
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'projects.get_projects');
  assert.equal(c.summary.access_tier, 'owner');
  assert.equal(c.summary.caller_role, 'owner');
  assert.equal(c.summary.unique_count, 1007);
  assert.equal(c.summary.groups_by_access_tier.owner, 1);
});

test('quota breakdown compact keeps cache_hit and timings', () => {
  const c = compactExecuteSummary(
    {
      ok: true,
      data: {
        success: true,
        cache_hit: true,
        source: 'measure_v2',
        artifact: { used_gate: 10, used_live: 8, limit: -1 },
        release_pointer_issues: [{ issue: 'dangling_release_pointer' }],
        breakdown_timings_ms: { total: 0.2 },
      },
    },
    { full: false },
  );
  assert.equal(c.summary.kind, 'hosting.quota.breakdown');
  assert.equal(c.summary.cache_hit, true);
  assert.equal(c.summary.pointer_issue_count, 1);
  assert.equal(c.summary.breakdown_timings_ms.total, 0.2);
});