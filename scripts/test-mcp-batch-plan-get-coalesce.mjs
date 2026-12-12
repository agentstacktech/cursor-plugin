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
assert.equal(out.steps[0].id, 'a');
assert.equal(out.steps[1].id, 'b');

const linked = coalesceDuplicatePlanGetInBatch({
  steps: [
    { id: 'p1', action: 'agents.plan_get', params: { project_id: 1, detail: 'compact' } },
    { id: 'p2', action: 'agents.plan_get', params: { project_id: 1, detail: 'compact' } },
    { id: 'next', action: 'agents.work_next', dependsOn: ['p2'], params: { project_id: 1 } },
  ],
});
assert.equal(linked.dropped, 1);
assert.deepEqual(linked.batch.steps[1].dependsOn, ['p1']);

const pages = coalesceDuplicatePlanGetInBatch({
  steps: [
    { id: 'pg1', action: 'agents.plan_get', params: { project_id: 1, page_id: 'a' } },
    { id: 'pg2', action: 'agents.plan_get', params: { project_id: 1, page_id: 'b' } },
  ],
});
assert.equal(pages.dropped, 0);

const distinct = coalesceDuplicatePlanGetInBatch({
  steps: [
    { action: 'agents.plan_get', params: { project_id: 1, detail: 'summary' } },
    { action: 'agents.plan_get', params: { project_id: 1, detail: 'body', node_id: 'n1' } },
  ],
});
assert.equal(distinct.dropped, 0);

console.log('✔ coalesceDuplicatePlanGetInBatch');