import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HOSTING_GREP_CAP,
  splitHostingGrepSteps,
  splitHostingPatchSteps,
} from './lib/mcpOpBatchSplit.mjs';

test('splitHostingGrepSteps splits only grep tail into cap-sized executes', () => {
  const batch = {
    context: { project_id: 1 },
    steps: [
      { id: 'g1', action: 'hosting.bucket.grep', params: { pattern: 'a', prefix: 'src/' } },
      { id: 'g2', action: 'hosting.workspace.grep', params: { pattern: 'b', prefix: 'src/' } },
      { id: 'g3', action: 'hosting.bucket.grep', params: { pattern: 'c', prefix: 'src/' } },
      { id: 'ping', action: 'system.ping', params: {} },
    ],
  };
  const parts = splitHostingGrepSteps(batch);
  assert.ok(parts);
  assert.equal(parts.length, 2);
  assert.equal(parts[0].steps.length, HOSTING_GREP_CAP);
  assert.equal(parts[1].steps.length, 2);
  assert.equal(parts[1].steps[1].action, 'system.ping');
});

test('splitHostingGrepSteps no-op when within cap', () => {
  const batch = {
    steps: [
      { action: 'hosting.bucket.grep', params: {} },
      { action: 'hosting.bucket.grep', params: {} },
    ],
  };
  assert.equal(splitHostingGrepSteps(batch), null);
});

test('splitHostingPatchSteps unchanged smoke', () => {
  const batch = { steps: [{ action: 'system.ping', params: {} }] };
  assert.equal(splitHostingPatchSteps(batch), null);
});