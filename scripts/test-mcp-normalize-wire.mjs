import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeSingleExecuteEnvelope } from './lib/mcpNormalizeWire.mjs';

test('normalize preserves multi-step batch when root data is null but steps exist', () => {
  const raw = {
    ok: true,
    summary: { total: 2, succeeded: 2 },
    steps: [
      { id: 'a', status: 'success', action: 'agents.plan_cleanup_preview' },
      { id: 'b', status: 'success', action: 'diagnostics.reports.backlog_summary' },
    ],
    orphan_count: 0,
    open_count: 12,
  };
  const out = normalizeSingleExecuteEnvelope(raw);
  assert.equal(out.data.steps.length, 2);
  assert.equal(out.steps.length, 2);
});