import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeStepParams } from './mcpOpParams.mjs';

test('diagnostics.report_list maps include_status to status when status omitted', () => {
  const out = normalizeStepParams(1, { include_status: 'open', limit: 5 }, 'diagnostics.report_list');
  assert.equal(out.status, 'open');
  assert.equal(out.limit, 5);
});

test('diagnostics.report_list keeps explicit status over include_status', () => {
  const out = normalizeStepParams(
    1,
    { status: 'resolved', include_status: 'open' },
    'diagnostics.report_list',
  );
  assert.equal(out.status, 'resolved');
});