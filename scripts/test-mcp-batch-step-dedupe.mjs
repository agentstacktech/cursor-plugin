import assert from 'node:assert/strict';
import { dedupeBatchStepsInBatch } from './lib/mcpBatchStepDedupe.mjs';

const batch = {
  steps: [
    { id: 'a', action: 'agents.work_next', params: { project_id: 1, detail: 'compact' } },
    { id: 'b', action: 'system.ping', params: {} },
    { id: 'c', action: 'agents.work_next', params: { detail: 'compact', project_id: 1 } },
  ],
};

const { batch: out, dropped } = dedupeBatchStepsInBatch(batch);
assert.equal(dropped, 1);
assert.equal(out.steps.length, 2);
assert.equal(out.steps[0].id, 'a');
assert.equal(out.steps[1].id, 'b');

console.log('✔ dedupeBatchStepsInBatch');