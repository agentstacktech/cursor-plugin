import assert from 'node:assert/strict';
import { coalesceDuplicatePlanGetInBatch } from './lib/mcpBatchPlanGetCoalesce.mjs';

const batch = {
  context: { project_id: 1 },
  steps: [
    { id: 'a', action: 'agents.plan_get', params: { project_id: 1, detail: 'compact' } },
    { id: 'b', action: 'agents.work_next', params: { project_id: 1 } },
    { id: 'c', action: 'agents.plan_get', params: { project_id: 1, detail: 'compact' } },
  ],
};

const { batch: out, dropped } = coalesceDuplicatePlanGetInBatch(batch);
assert.equal(dropped, 1);
assert.equal(out.steps.length, 2);
assert.equal(out.steps[0].id, 'b');
assert.equal(out.steps[1].id, 'c');

const distinct = coalesceDuplicatePlanGetInBatch({
  steps: [
    { action: 'agents.plan_get', params: { project_id: 1, detail: 'summary' } },
    { action: 'agents.plan_get', params: { project_id: 1, detail: 'body', node_id: 'n1' } },
  ],
});
assert.equal(distinct.dropped, 0);

console.log('✔ coalesceDuplicatePlanGetInBatch');