import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  firstFailedStepIndex,
  stepsFromFailedEnvelope,
} from './lib/mcpBatchResume.mjs';

const fixture = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'mcp-step-golden.json'),
    'utf8',
  ),
);

test('stepsFromFailedEnvelope slices from failed_step_index', () => {
  const steps = stepsFromFailedEnvelope(fixture.failed_partial);
  assert.equal(steps.length, 2);
  assert.equal(steps[0].action, 'agents.work_next');
  assert.equal(steps[1].action, 'diagnostics.reports.backlog_summary');
});

test('firstFailedStepIndex infers resume slice without failed_step_index', () => {
  const steps = [
    { id: 'plan', status: 'success' },
    { id: 'reports', status: 'error', action: 'diagnostics.reports.backlog_summary' },
  ];
  assert.equal(firstFailedStepIndex(steps), 1);
  const resume = stepsFromFailedEnvelope({ partial_success: true, steps });
  assert.equal(resume?.length, 1);
  assert.equal(resume[0].action, 'diagnostics.reports.backlog_summary');
});