import assert from 'node:assert/strict';
import { coalesceDuplicatePlanGetInBatch } from './lib/mcpBatchPlanGetCoalesce.mjs';

const named = {
  context: { project_id: 1 },
  steps: [
    { id: 'a', action: 'agents.plan_get', params: { project_id: 1 } },
    { id: 'b', action: 'agents.work_next', params: { project_id: 1 } },
    { id: 'c', action: 'agents.plan_get', params: { project_id: 1 } },
  ],
};
const namedOut = coalesceDuplicatePlanGetInBatch(named);
assert.equal(namedOut.dropped, 0);
assert.deepEqual(namedOut.batch.steps.map((step) => step.id), ['a', 'b', 'c']);

const linked = coalesceDuplicatePlanGetInBatch({
  steps: [
    { action: 'agents.plan_get', params: { project_id: 1 } },
    { action: 'agents.plan_get', params: { project_id: 1 } },
    { action: 'agents.work_next', dependsOn: ['step_1'], params: { project_id: 1 } },
  ],
});
assert.equal(linked.dropped, 0);

const referenced = coalesceDuplicatePlanGetInBatch({
  steps: [
    { action: 'agents.plan_get', params: { project_id: 1 } },
    { action: 'agents.plan_get', params: { project_id: 1 } },
    { action: 'projects.patch_data', params: { source: { from: 'step_1.value' } } },
  ],
});
assert.equal(referenced.dropped, 0);

const conditional = coalesceDuplicatePlanGetInBatch({
  steps: [
    { action: 'agents.plan_get', params: { project_id: 1 } },
    { action: 'agents.plan_get', if: { from: 'step_0.ok' }, params: { project_id: 1 } },
  ],
});
assert.equal(conditional.dropped, 0);

const unknownMetadata = coalesceDuplicatePlanGetInBatch({
  steps: [
    { action: 'agents.plan_get', params: { project_id: 1 } },
    { action: 'agents.plan_get', params: { project_id: 1 }, receipt: { mode: 'full' } },
  ],
});
assert.equal(unknownMetadata.dropped, 0);

const referencedMetadata = coalesceDuplicatePlanGetInBatch({
  steps: [
    { action: 'agents.plan_get', params: { project_id: 1 } },
    {
      action: 'agents.plan_get',
      params: { project_id: 1 },
      metadata: { source: { from: 'step_0.value' } },
    },
  ],
});
assert.equal(referencedMetadata.dropped, 0);

const templatedReference = coalesceDuplicatePlanGetInBatch({
  steps: [
    { action: 'agents.plan_get', params: { project_id: 1 } },
    { action: 'agents.plan_get', params: { project_id: 1 } },
    { action: 'projects.patch_data', params: { source: 'copy-{{step_1.result.id}}' } },
  ],
});
assert.equal(templatedReference.dropped, 0);

const jsonSchemaReference = coalesceDuplicatePlanGetInBatch({
  steps: [
    { action: 'agents.plan_get', params: { project_id: 1 } },
    { action: 'agents.plan_get', params: { project_id: 1 } },
    { action: 'projects.patch_data', params: { source: { $ref: 'step_1.result' } } },
  ],
});
assert.equal(jsonSchemaReference.dropped, 0);

const unknownDependency = coalesceDuplicatePlanGetInBatch({
  steps: [
    { action: 'agents.plan_get', params: { project_id: 1 } },
    { action: 'agents.plan_get', params: { project_id: 1 }, runAfter: ['step_0'] },
  ],
});
assert.equal(unknownDependency.dropped, 0);

const distinctReads = coalesceDuplicatePlanGetInBatch({
  steps: [
    {
      action: 'agents.plan_get',
      params: { project_id: 1, max_depth: 1, include_execution_eligibility: false },
    },
    {
      action: 'agents.plan_get',
      params: { project_id: 1, max_depth: 3, include_execution_eligibility: true },
    },
  ],
});
assert.equal(distinctReads.dropped, 0);

const adjacentAnonymousReads = coalesceDuplicatePlanGetInBatch({
  steps: [
    { action: 'agents.plan_get', params: { project_id: 1, detail: 'compact' } },
    { action: 'agents.plan_get', params: { detail: 'compact', project_id: 1 } },
  ],
});
assert.equal(adjacentAnonymousReads.dropped, 1);
assert.equal(adjacentAnonymousReads.batch.steps.length, 1);

const separatedByAction = coalesceDuplicatePlanGetInBatch({
  steps: [
    { action: 'agents.plan_get', params: { project_id: 1 } },
    { action: 'agents.work_next', params: { project_id: 1 } },
    { action: 'agents.plan_get', params: { project_id: 1 } },
  ],
});
assert.equal(separatedByAction.dropped, 0);

console.log('✔ coalesceDuplicatePlanGetInBatch preserves batch step identity');
