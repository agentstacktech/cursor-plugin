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
assert.equal(dropped, 0);
assert.equal(out.steps.length, 3);

const pings = {
  steps: [
    { id: 'p1', action: 'system.ping', params: {} },
    { id: 'p2', action: 'system.ping', params: {} },
  ],
};
const pingsOut = dedupeBatchStepsInBatch(pings);
assert.equal(pingsOut.dropped, 0);
assert.equal(pingsOut.batch.steps.length, 2);

const anon = {
  steps: [
    { action: 'system.ping', params: {} },
    { action: 'system.ping', params: {} },
  ],
};
const anonOut = dedupeBatchStepsInBatch(anon);
assert.equal(anonOut.dropped, 1);
assert.equal(anonOut.batch.steps.length, 1);

console.log('✔ dedupeBatchStepsInBatch');