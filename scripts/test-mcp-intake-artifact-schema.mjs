import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import {
  INTAKE_ARTIFACT_PATH,
  buildIntakeArtifactFields,
  intakeBacklogMetricsMissing,
} from './lib/mcpIntakeArtifact.mjs';

test('buildIntakeArtifactFields merged_actionable prefer work_next when no orphans', () => {
  const view = {
    steps: [
      {
        action: 'diagnostics.reports.backlog_summary',
        status: 'success',
        result: { data: { orphan_count: 0, orphan_reports: [] } },
      },
    ],
  };
  const fields = buildIntakeArtifactFields(view, 1);
  assert.equal(fields.merged_actionable.prefer, 'work_next');
  assert.equal(fields.orphan_backlog.orphan_count, 0);
});

test('buildIntakeArtifactFields prefers orphan_ingest when orphans exist', () => {
  const view = {
    steps: [
      {
        action: 'diagnostics.reports.backlog_summary',
        status: 'success',
        result: {
          data: {
            orphan_count: 2,
            orphan_reports: [{ report_id: 'rpt-a' }, { report_id: 'rpt-b' }],
          },
        },
      },
    ],
  };
  const fields = buildIntakeArtifactFields(view, 1);
  assert.equal(fields.merged_actionable.prefer, 'orphan_ingest');
  assert.deepEqual(fields.merged_actionable.suggested_report_ids, ['rpt-a', 'rpt-b']);
});

test('buildIntakeArtifactFields S3-only orphans prefer work_next', () => {
  const view = {
    steps: [
      {
        action: 'diagnostics.reports.backlog_summary',
        status: 'success',
        result: {
          data: {
            orphan_count: 2,
            orphan_ingestable_count: 0,
            orphan_reports: [
              { report_id: 'rpt-a', severity: 's3' },
              { report_id: 'rpt-b', severity: 'S3' },
            ],
          },
        },
      },
    ],
  };
  const fields = buildIntakeArtifactFields(view, 1);
  assert.equal(fields.merged_actionable.prefer, 'work_next');
  assert.equal(fields.orphan_backlog.orphan_ingestable_count, 0);
  assert.deepEqual(fields.merged_actionable.report_ids, []);
});

test('buildIntakeArtifactFields sets before_claim when work_next requires full hydrate', () => {
  const view = {
    steps: [
      {
        action: 'agents.work_next',
        status: 'success',
        result: {
          data: { operator_claim_requires_full_hydrate: true, graph_revision: 2174 },
        },
      },
    ],
  };
  const fields = buildIntakeArtifactFields(view, 1);
  assert.equal(fields.merged_actionable.operator_claim_requires_full_hydrate, true);
  assert.equal(fields.merged_actionable.before_claim, 'npm run mcp:op -- work-next');
});

test('buildIntakeArtifactFields exposes plan_revision_at_intake from plan_get step', () => {
  const view = {
    steps: [
      {
        action: 'agents.plan_get',
        status: 'success',
        result: { data: { revision: 1667, graph_revision: 1667 } },
      },
      {
        action: 'agents.work_next',
        status: 'success',
        result: { data: { graph_revision: 1668 } },
      },
    ],
  };
  const fields = buildIntakeArtifactFields(view, 1);
  assert.equal(fields.plan_revision_at_intake, 1667);
});

test('buildIntakeArtifactFields sets before_apply when orphan ingest blocked by ingest_ready', () => {
  const view = {
    steps: [
      {
        action: 'diagnostics.reports.backlog_summary',
        status: 'success',
        result: { orphan_count: 2, orphan_ingestable_count: 1 },
      },
      {
        action: 'agents.work_next',
        status: 'success',
        result: {
          graph_limits: { ingest_ready: false, byte_pressure: true },
        },
      },
    ],
  };
  const fields = buildIntakeArtifactFields(view, 1);
  assert.equal(fields.merged_actionable.prefer, 'orphan_ingest');
  assert.match(
    fields.merged_actionable.before_apply,
    /agents\.plan_heal_leaf/,
  );
  assert.equal(fields.merged_actionable.ingest_ready, false);
});

test('buildIntakeArtifactFields pulls ingest ids from work_next panel when manifest hoists only counts', () => {
  const view = {
    steps: [
      {
        action: 'diagnostics.reports.backlog_summary',
        status: 'success',
        result: {
          orphan_count: 1,
          orphan_ingestable_count: 1,
          orphan_count_source: 'manifest_only',
        },
      },
      {
        action: 'agents.work_next',
        status: 'success',
        result: {
          data: {
            orphan_backlog_top3: {
              orphan_count: 1,
              items: [{ report_id: 'rpt_hosting_vite', summary: 'node_vite' }],
            },
          },
        },
      },
    ],
  };
  const fields = buildIntakeArtifactFields(view, 1);
  assert.equal(fields.merged_actionable.prefer, 'orphan_ingest');
  assert.deepEqual(fields.merged_actionable.report_ids, ['rpt_hosting_vite']);
});

test('intakeBacklogMetricsMissing accepts work_next orphan panel when reports thin', () => {
  const view = {
    steps: [
      {
        id: 'plan',
        action: 'agents.plan_get',
        status: 'success',
        result: { data: { revision: 1 } },
      },
      {
        id: 'reports',
        action: 'diagnostics.reports.backlog_summary',
        status: 'error',
        error_code: 'client_timeout',
      },
      {
        id: 'wg',
        action: 'agents.work_next',
        status: 'success',
        result: {
          data: {
            orphan_backlog_panel: { orphan_count: 0, graph_revision: 1 },
          },
        },
      },
    ],
  };
  assert.equal(intakeBacklogMetricsMissing(view), false);
});

test('skip backlog tail carries open_count from recent artifact without repair step', () => {
  mkdirSync(dirname(INTAKE_ARTIFACT_PATH), { recursive: true });
  writeFileSync(
    INTAKE_ARTIFACT_PATH,
    JSON.stringify({
      ok: true,
      project_id: 1,
      polled_at: new Date().toISOString(),
      graph_revision: 9,
      orphan_backlog: {
        orphan_count: 0,
        orphan_count_source: 'backlog_summary',
        open_count: 142,
        open_count_audited: 140,
      },
    }),
    'utf8',
  );
  const skipEnv = process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY;
  process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY = '1';
  try {
    const view = {
      steps: [
        {
          id: 'plan',
          action: 'agents.plan_get',
          status: 'success',
          result: { data: { revision: 9 } },
        },
        { id: 'wg', action: 'agents.work_next', status: 'success' },
      ],
    };
    assert.equal(intakeBacklogMetricsMissing(view), false);
    const fields = buildIntakeArtifactFields(view, 1);
    assert.equal(fields.orphan_backlog.orphan_count_source, 'skip_orphan_zero');
    assert.equal(fields.orphan_backlog.open_count, 142);
    assert.equal(fields.intake_open_count_carried, true);
  } finally {
    if (skipEnv === undefined) delete process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY;
    else process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY = skipEnv;
  }
});

test('skip backlog tail without reports step is not missing and labels skip_orphan_zero', () => {
  const prev = process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY;
  process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY = '1';
  try {
    writeFileSync(
      INTAKE_ARTIFACT_PATH,
      JSON.stringify({
        ok: true,
        project_id: 1,
        polled_at: new Date(0).toISOString(),
        graph_revision: 0,
        orphan_backlog: { orphan_count_source: 'skip_orphan_zero', orphan_count: null },
      }),
      'utf8',
    );
    const view = {
      steps: [
        { id: 'plan', action: 'agents.plan_get', status: 'success' },
        { id: 'wg', action: 'agents.work_next', status: 'success' },
      ],
    };
    assert.equal(intakeBacklogMetricsMissing(view), true);
    const fields = buildIntakeArtifactFields(view, 1);
    assert.equal(fields.orphan_backlog.orphan_count, null);
    assert.equal(fields.orphan_backlog.orphan_count_source, 'skip_orphan_zero');
    assert.equal(fields.orphan_backlog.intakeBacklogMetricsMissing, true);
    assert.equal(fields.intake_tail_backlog_skipped, true);
  } finally {
    if (prev === undefined) delete process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY;
    else process.env.AGENTSTACK_MCP_INTAKE_SKIP_BACKLOG_SUMMARY = prev;
  }
});