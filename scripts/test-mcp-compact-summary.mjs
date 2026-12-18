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

test('full mode returns raw envelope', () => {
  const raw = { ok: true, steps: [] };
  assert.deepEqual(compactExecuteSummary(raw, { full: true }), raw);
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

test('diagnostics.reports.list compact surfaces count and top ids', () => {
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