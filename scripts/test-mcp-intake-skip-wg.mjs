import assert from 'node:assert/strict';
import test from 'node:test';
import { readArtifactPlanWorkGraphPressure } from './lib/mcpOpPresets.mjs';

test('intake skip reads counts_by_status without requiring kind', () => {
  const raw = {
    steps: [
      {
        summary: {
          counts_by_status: { pending: 2, ready: 0, blocked: 0 },
        },
      },
    ],
  };
  assert.equal(readArtifactPlanWorkGraphPressure(raw), true);
});

test('intake skip stays off when pending/ready/blocked are zero', () => {
  const raw = {
    plan_summary: { counts_by_status: { pending: 0, ready: 0, blocked: 0 } },
  };
  assert.equal(readArtifactPlanWorkGraphPressure(raw), false);
});

test('intake skip does not skip when blocked > 0 on artifact counts', () => {
  const raw = {
    counts_by_status: { pending: 0, ready: 0, blocked: 1 },
  };
  assert.equal(readArtifactPlanWorkGraphPressure(raw), true);
});
