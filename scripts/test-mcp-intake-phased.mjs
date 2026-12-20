import assert from 'node:assert/strict';
import test from 'node:test';

import {
  intakeCollectionOk,
  intakeMaxHttpAttempts,
  intakeSequentialBudgetMs,
  intakeStepErrorEnvelope,
  intakeTailStepTimeoutMs,
  intakeTotalTimeoutMs,
  mergeExecuteViews,
  intakeParamsFreeVarBatchError,
  planRevisionFromIntakeResponse,
  removeStaleIntakeLockIfNeeded,
  responseSteps,
  synthesizeStepsFromWireEnvelope,
} from './lib/mcpIntakePhased.mjs';
import {
  intakeIngestDryRunProbeEnabled,
  intakeTailStepIds,
} from './lib/mcpOpPresets.mjs';
import {
  batchTimeoutMs,
  busNotifyTimeoutMs,
  timeoutMsForAction,
} from './lib/mcpOpTimeout.mjs';
import {
  buildIntakeArtifactFields,
  intakeBacklogDeploySkewFromView,
  intakeBacklogMetricsMissing,
  injectIntakeBacklogRepair,
  patchIntakeViewWithBacklogRepair,
} from './lib/mcpIntakeArtifact.mjs';

test('intakeParamsFreeVarBatchError detects prod closure message', () => {
  assert.equal(
    intakeParamsFreeVarBatchError(
      new Error(
        "cannot access free variable 'params' where it is not associated with a value in enclosing scope",
      ),
    ),
    true,
  );
  assert.equal(intakeParamsFreeVarBatchError({ ok: true, steps: [] }), false);
});

test('intake total deadline covers sequential step budget', () => {
  const prev = process.env.AGENTSTACK_MCP_INTAKE_TOTAL_TIMEOUT_MS;
  const prevSkip = process.env.AGENTSTACK_MCP_INTAKE_SKIP_INBOX;
  delete process.env.AGENTSTACK_MCP_INTAKE_TOTAL_TIMEOUT_MS;
  process.env.AGENTSTACK_MCP_INTAKE_SKIP_INBOX = '1';
  const total = intakeTotalTimeoutMs();
  assert.ok(total >= intakeSequentialBudgetMs());
  assert.ok(total <= 900_000);
  if (prev !== undefined) process.env.AGENTSTACK_MCP_INTAKE_TOTAL_TIMEOUT_MS = prev;
  else delete process.env.AGENTSTACK_MCP_INTAKE_TOTAL_TIMEOUT_MS;
  if (prevSkip !== undefined) process.env.AGENTSTACK_MCP_INTAKE_SKIP_INBOX = prevSkip;
  else delete process.env.AGENTSTACK_MCP_INTAKE_SKIP_INBOX;
});

test('intake total deadline and HTTP attempts are bounded', () => {
  assert.ok(intakeTotalTimeoutMs() >= 120_000);
  assert.ok(intakeTotalTimeoutMs() <= 900_000);
  assert.ok(intakeMaxHttpAttempts() >= 1 && intakeMaxHttpAttempts() <= 4);
});

test('tail step timeouts are bounded per step', () => {
  const prevTail = process.env.AGENTSTACK_MCP_INTAKE_TAIL_TIMEOUT_MS;
  const prevPlan = process.env.AGENTSTACK_MCP_INTAKE_PLAN_TIMEOUT_MS;
  const prevHeavy = process.env.AGENTSTACK_MCP_HEAVY_TIMEOUT_MS;
  delete process.env.AGENTSTACK_MCP_INTAKE_TAIL_TIMEOUT_MS;
  delete process.env.AGENTSTACK_MCP_INTAKE_PLAN_TIMEOUT_MS;
  delete process.env.AGENTSTACK_MCP_HEAVY_TIMEOUT_MS;
  assert.equal(intakeTailStepTimeoutMs('whoami'), 30_000);
  assert.equal(intakeTailStepTimeoutMs('plan'), 45_000);
  assert.equal(intakeTailStepTimeoutMs('reports'), 45_000);
  assert.equal(intakeTailStepTimeoutMs('ingest_probe'), 90_000);
  assert.equal(intakeTailStepTimeoutMs('wg'), 60_000);
  if (prevTail !== undefined) process.env.AGENTSTACK_MCP_INTAKE_TAIL_TIMEOUT_MS = prevTail;
  else delete process.env.AGENTSTACK_MCP_INTAKE_TAIL_TIMEOUT_MS;
  if (prevPlan !== undefined) process.env.AGENTSTACK_MCP_INTAKE_PLAN_TIMEOUT_MS = prevPlan;
  else delete process.env.AGENTSTACK_MCP_INTAKE_PLAN_TIMEOUT_MS;
  if (prevHeavy !== undefined) process.env.AGENTSTACK_MCP_HEAVY_TIMEOUT_MS = prevHeavy;
  else delete process.env.AGENTSTACK_MCP_HEAVY_TIMEOUT_MS;
});

test('batchTimeoutMs uses heaviest step in batch', () => {
  const ms = batchTimeoutMs({
    steps: [
      { action: 'auth.get_profile' },
      { action: 'agents.work_next' },
    ],
  });
  assert.ok(ms >= 120_000);
});

test('batchTimeoutMs uses short bus notify budget for ack/reply', () => {
  const prevInbox = process.env.AGENTSTACK_MCP_INTAKE_INBOX_TIMEOUT_MS;
  const prevBus = process.env.AGENTSTACK_MCP_BUS_NOTIFY_TIMEOUT_MS;
  process.env.AGENTSTACK_MCP_INTAKE_INBOX_TIMEOUT_MS = '90000';
  process.env.AGENTSTACK_MCP_BUS_NOTIFY_TIMEOUT_MS = '45000';
  try {
    const notifyMs = busNotifyTimeoutMs();
    const ack = batchTimeoutMs({ steps: [{ action: 'bots.bus.ack' }] });
    const reply = batchTimeoutMs({ steps: [{ action: 'bots.bus.reply' }] });
    const inbox = timeoutMsForAction('bots.bus.inbox_operator_intake');
    assert.equal(ack, notifyMs);
    assert.equal(reply, notifyMs);
    assert.equal(notifyMs, 45_000);
    assert.equal(inbox, 90_000);
    assert.ok(inbox > notifyMs);
  } finally {
    if (prevInbox !== undefined) {
      process.env.AGENTSTACK_MCP_INTAKE_INBOX_TIMEOUT_MS = prevInbox;
    } else {
      delete process.env.AGENTSTACK_MCP_INTAKE_INBOX_TIMEOUT_MS;
    }
    if (prevBus !== undefined) {
      process.env.AGENTSTACK_MCP_BUS_NOTIFY_TIMEOUT_MS = prevBus;
    } else {
      delete process.env.AGENTSTACK_MCP_BUS_NOTIFY_TIMEOUT_MS;
    }
  }
});

test('graph_health_meta uses probe timeout not heavy sync budget', () => {
  const meta = timeoutMsForAction('agents.graph_health_meta');
  const full = timeoutMsForAction('agents.graph_health');
  assert.ok(meta <= 45_000);
  assert.ok(full > meta);
});

test('stale intake lock helper is exported', () => {
  assert.equal(typeof removeStaleIntakeLockIfNeeded, 'function');
});

test('synthesizeStepsFromWireEnvelope maps compact whoami to intake step', () => {
  const steps = synthesizeStepsFromWireEnvelope({
    ok: true,
    _operator_step_id: 'whoami',
    completion: { completed: ['bots.bus.whoami'] },
    data: { credential_kind: 'api_key' },
  });
  assert.equal(steps?.length, 1);
  assert.equal(steps[0].id, 'whoami');
  assert.equal(steps[0].status, 'success');
});

test('synthesizeStepsFromWireEnvelope expands partial tail receipt', () => {
  const steps = synthesizeStepsFromWireEnvelope({
    ok: false,
    partial_success: true,
    failed_step_index: 1,
    failed_step_error_code: 'client_timeout',
    completion: {
      completed: ['agents.plan_get'],
      pending: [{ action: 'diagnostics.reports.backlog_summary' }, { action: 'agents.work_next' }],
    },
    data: { revision: 99 },
  });
  assert.equal(steps?.length, 3);
  assert.equal(steps[0].id, 'plan');
  assert.equal(steps[0].status, 'success');
  assert.equal(steps[0].result?.data?.revision, 99);
  assert.equal(steps[1].action, 'diagnostics.reports.backlog_summary');
  assert.equal(steps[1].status, 'error');
  assert.equal(steps[2].id, 'wg');
});

test('intakeCollectionOk passes skip-inbox tail when wire v2 steps synthesized', () => {
  const tail = mergeExecuteViews([
    {
      ok: true,
      _operator_step_id: 'plan',
      completion: { completed: ['agents.plan_get'] },
      data: { revision: 1 },
    },
    {
      ok: true,
      _operator_step_id: 'reports',
      completion: { completed: ['diagnostics.reports.backlog_summary'] },
      data: { orphan_count: 0 },
    },
    {
      ok: true,
      _operator_step_id: 'wg',
      completion: { completed: ['agents.work_next'] },
      data: { state: 'actionable' },
    },
  ]);
  const merged = mergeExecuteViews([
    {
      ok: true,
      _operator_step_id: 'whoami',
      completion: { completed: ['bots.bus.whoami'] },
      data: {},
    },
    tail,
  ]);
  assert.equal(responseSteps(merged).length, 4);
  assert.equal(
    intakeCollectionOk(merged, { fallback: null, skipInbox: true }),
    true,
  );
});

test('skip-inbox collectionOk when wg tail omitted (plan only)', () => {
  const prevSkip = process.env.AGENTSTACK_MCP_INTAKE_SKIP_WG;
  process.env.AGENTSTACK_MCP_INTAKE_SKIP_WG = '1';
  const prevBacklog = process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY;
  process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY = '1';
  try {
    assert.deepEqual(intakeTailStepIds(), ['plan']);
    const view = {
      ok: true,
      steps: [{ id: 'plan', status: 'success' }],
    };
    assert.equal(intakeCollectionOk(view, { skipInbox: true }), true);
  } finally {
    if (prevSkip === undefined) delete process.env.AGENTSTACK_MCP_INTAKE_SKIP_WG;
    else process.env.AGENTSTACK_MCP_INTAKE_SKIP_WG = prevSkip;
    if (prevBacklog === undefined) delete process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY;
    else process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY = prevBacklog;
  }
});

test('skip-inbox collectionOk when backlog tail omitted (plan+wg only)', () => {
  const prevSkip = process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY;
  const prevWg = process.env.AGENTSTACK_MCP_INTAKE_SKIP_WG;
  process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY = '1';
  process.env.AGENTSTACK_MCP_INTAKE_SKIP_WG = '0';
  try {
    assert.deepEqual(intakeTailStepIds(), ['plan', 'wg']);
    const view = {
      ok: true,
      steps: [
        { id: 'plan', status: 'success' },
        { id: 'wg', status: 'success' },
      ],
    };
    assert.equal(intakeCollectionOk(view, { skipInbox: true }), true);
  } finally {
    if (prevSkip === undefined) delete process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY;
    else process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY = prevSkip;
    if (prevWg === undefined) delete process.env.AGENTSTACK_MCP_INTAKE_SKIP_WG;
    else process.env.AGENTSTACK_MCP_INTAKE_SKIP_WG = prevWg;
  }
});

test('skip-inbox collectionOk includes ingest_probe when probe env on', () => {
  const prev = process.env.AGENTSTACK_MCP_INTAKE_INGEST_PROBE;
  const prevSkip = process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY;
  const prevOrphanZero = process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_WHEN_ORPHAN_ZERO;
  process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY = '0';
  process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_WHEN_ORPHAN_ZERO = '0';
  process.env.AGENTSTACK_MCP_INTAKE_INGEST_PROBE = '1';
  try {
    assert.equal(intakeIngestDryRunProbeEnabled(), true);
    assert.deepEqual(intakeTailStepIds(), ['plan', 'reports', 'ingest_probe', 'wg']);
    const view = {
      ok: true,
      steps: [
        { id: 'plan', status: 'success' },
        { id: 'reports', status: 'success' },
        { id: 'wg', status: 'success' },
      ],
    };
    assert.equal(intakeCollectionOk(view, { skipInbox: true }), false);
    view.steps.splice(2, 0, { id: 'ingest_probe', status: 'success' });
    assert.equal(intakeCollectionOk(view, { skipInbox: true }), true);
  } finally {
    if (prev === undefined) delete process.env.AGENTSTACK_MCP_INTAKE_INGEST_PROBE;
    else process.env.AGENTSTACK_MCP_INTAKE_INGEST_PROBE = prev;
    if (prevSkip === undefined) delete process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY;
    else process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY = prevSkip;
    if (prevOrphanZero === undefined) {
      delete process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_WHEN_ORPHAN_ZERO;
    } else {
      process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_WHEN_ORPHAN_ZERO = prevOrphanZero;
    }
  }
});

test('planRevisionFromIntakeResponse reads compact plan step', () => {
  const rev = planRevisionFromIntakeResponse({
    ok: true,
    steps: [
      {
        id: 'plan',
        status: 'success',
        result: { data: { revision: 42 } },
      },
    ],
  });
  assert.equal(rev, 42);
});

test('intakeStepErrorEnvelope maps pool shed vs timeout', () => {
  const busy = intakeStepErrorEnvelope('g', 'wg', 'agents.work_next', {
    code: 'mcp_server_busy',
    message: 'database_pool_saturated',
  });
  assert.equal(busy.failed_step_error_code, 'mcp_server_busy');
  assert.equal(busy.steps[0].error_code, 'mcp_server_busy');
  const to = intakeStepErrorEnvelope('g', 'wg', 'agents.work_next', {
    message: 'The operation was aborted due to timeout',
  });
  assert.equal(to.failed_step_error_code, 'client_timeout');
});

test('mergeExecuteViews keeps collapsed sequential steps without completion receipt', () => {
  const merged = mergeExecuteViews([
    {
      ok: true,
      collapsed: true,
      _operator_step_id: 'backlog',
      _operator_step_action: 'diagnostics.reports.backlog_summary',
      data: { open_count: 0, orphan_count: 0 },
    },
    {
      ok: true,
      collapsed: true,
      _operator_step_id: 'resolved_wg',
      _operator_step_action: 'diagnostics.reports.reconcile_projections',
      data: { count: 0, dry_run: true },
    },
  ]);
  assert.equal(merged.ok, true);
  assert.equal(merged.steps.length, 2);
  assert.equal(merged.steps[0].id, 'backlog');
  assert.equal(merged.steps[1].action, 'diagnostics.reports.reconcile_projections');
});

test('mergeExecuteViews marks partial when any step errors', () => {
  const merged = mergeExecuteViews([
    { ok: true, steps: [{ id: 'plan', status: 'success' }] },
    {
      ok: false,
      steps: [{ id: 'wg', status: 'error', error_code: 'client_timeout' }],
    },
  ]);
  assert.equal(merged.ok, false);
  assert.equal(merged.partial_success, true);
  assert.equal(merged.steps.length, 2);
});

test('buildIntakeArtifactFields reads hoisted backlog counters when step body empty', () => {
  const view = {
    ok: true,
    orphan_count: 3,
    orphan_ingestable_count: 3,
    open_count: 50,
    steps: [
      {
        id: 'reports',
        action: 'diagnostics.reports.backlog_summary',
        status: 'success',
        result: { data: null },
      },
    ],
  };
  const fields = buildIntakeArtifactFields(view, 1);
  assert.equal(fields.orphan_backlog.orphan_count, 3);
  assert.equal(fields.orphan_backlog.orphan_count_source, 'backlog_summary');
  assert.equal(fields.merged_actionable.prefer, 'orphan_ingest');
});

test('buildIntakeArtifactFields reads hoisted backlog on execute envelope root', () => {
  const fields = buildIntakeArtifactFields(
    {
      ok: true,
      orphan_count: 2,
      open_count: 188,
      steps: [
        {
          id: 'reports',
          action: 'diagnostics.reports.backlog_summary',
          status: 'success',
          result: null,
        },
      ],
    },
    1,
  );
  assert.equal(fields.orphan_backlog.orphan_count, 2);
  assert.equal(fields.orphan_backlog.orphan_count_source, 'backlog_summary');
});

test('buildIntakeArtifactFields reads backlog hoists on reports step root when result null', () => {
  const view = {
    ok: true,
    steps: [
      {
        id: 'reports',
        action: 'diagnostics.reports.backlog_summary',
        status: 'success',
        result: null,
        orphan_count: 0,
        open_count: 42,
      },
    ],
  };
  const fields = buildIntakeArtifactFields(view, 1);
  assert.equal(fields.orphan_backlog.orphan_count, 0);
  assert.equal(fields.orphan_backlog.orphan_count_source, 'backlog_summary');
  assert.equal(fields.merged_actionable.prefer, 'work_next');
});

test('buildIntakeArtifactFields finds backlog on batch mirror step when reports result null', () => {
  const view = {
    ok: true,
    steps: [
      {
        id: 'reports',
        action: 'diagnostics.reports.backlog_summary',
        status: 'success',
        result: null,
      },
      {
        id: 'plan',
        action: 'agents.plan_get',
        status: 'success',
        result: {
          data: {
            orphan_count: 2,
            orphan_reports: [{ report_id: 'rpt_abc' }, { report_id: 'rpt_def' }],
          },
        },
      },
    ],
  };
  const fields = buildIntakeArtifactFields(view, 1);
  assert.equal(fields.orphan_backlog.orphan_count, 2);
  assert.deepEqual(fields.merged_actionable.report_ids, ['rpt_abc', 'rpt_def']);
});

test('injectIntakeBacklogRepair adds synthetic reports when tail omitted backlog', () => {
  const view = {
    ok: true,
    partial_success: true,
    steps: [
      { id: 'plan', action: 'agents.plan_get', status: 'success' },
      { id: 'wg', action: 'agents.work_next', status: 'success' },
    ],
  };
  const repair = {
    ok: true,
    steps: [
      {
        id: 'reports',
        action: 'diagnostics.reports.backlog_summary',
        status: 'success',
        orphan_count: 0,
        open_count: 146,
      },
    ],
  };
  const patched = injectIntakeBacklogRepair(view, repair);
  const fields = buildIntakeArtifactFields(patched, 1);
  assert.equal(fields.orphan_backlog.orphan_count, 0);
  assert.equal(fields.orphan_backlog.orphan_count_source, 'backlog_summary');
});

test('patchIntakeViewWithBacklogRepair merges collapsed repair summary into reports step', () => {
  const view = {
    ok: true,
    steps: [
      {
        id: 'reports',
        action: 'diagnostics.reports.backlog_summary',
        status: 'success',
        result: null,
      },
    ],
  };
  const repair = {
    ok: true,
    steps: [
      {
        id: 'reports',
        action: 'diagnostics.reports.backlog_summary',
        status: 'success',
        result: null,
        orphan_count: 0,
        open_count: 169,
      },
    ],
  };
  const patched = patchIntakeViewWithBacklogRepair(view, repair);
  const fields = buildIntakeArtifactFields(patched, 1);
  assert.equal(fields.orphan_backlog.orphan_count, 0);
  assert.equal(fields.orphan_backlog.orphan_count_source, 'backlog_summary');
  assert.equal(fields.merged_actionable.prefer, 'work_next');
});

test('buildIntakeArtifactFields marks missing backlog metrics without false zero', () => {
  const view = {
    ok: true,
    steps: [
      {
        id: 'reports',
        action: 'diagnostics.reports.backlog_summary',
        status: 'success',
        result: {},
      },
    ],
  };
  const fields = buildIntakeArtifactFields(view, 1);
  assert.equal(fields.orphan_backlog.orphan_count, null);
  assert.equal(fields.orphan_backlog.orphan_count_source, 'missing');
  assert.equal(fields.merged_actionable.prefer, 'backlog_summary_refresh');
});

test('intakeBacklogMetricsMissing skips repair when reports hit deploy skew', () => {
  const view = {
    ok: false,
    partial_success: true,
    steps: [
      {
        id: 'reports',
        action: 'diagnostics.reports.backlog_summary',
        status: 'error',
        error_code: 'execution_error',
        error_message: {
          message:
            "stamp_backlog_open_manifest_census() got an unexpected keyword argument 'manifest_revision'",
        },
      },
    ],
  };
  assert.equal(intakeBacklogDeploySkewFromView(view), true);
  assert.equal(intakeBacklogMetricsMissing(view), false);
});

test('intakeBacklogMetricsMissing treats empty compact shell as missing', () => {
  const view = {
    ok: true,
    steps: [
      {
        id: 'reports',
        action: 'diagnostics.reports.backlog_summary',
        status: 'success',
        result: { ok: true, data: {}, envelope: 'compact' },
      },
    ],
  };
  assert.equal(buildIntakeArtifactFields(view, 1).orphan_backlog.orphan_count, null);
  assert.equal(intakeBacklogMetricsMissing(view), true);
});

test('intakeCollectionOk passes tail-reports-only when backlog step succeeds', () => {
  const merged = mergeExecuteViews([
    {
      ok: true,
      _operator_step_id: 'reports',
      completion: { completed: ['diagnostics.reports.backlog_summary'] },
      data: { orphan_count: 2 },
    },
  ]);
  assert.equal(
    intakeCollectionOk(merged, {
      fallback: null,
      skipInbox: true,
      tailReportsOnly: true,
    }),
    true,
  );
});