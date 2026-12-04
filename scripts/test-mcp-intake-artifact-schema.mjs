import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIntakeArtifactFields } from './lib/mcpIntakeArtifact.mjs';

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