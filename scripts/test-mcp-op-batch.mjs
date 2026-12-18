#!/usr/bin/env node
import assert from 'node:assert/strict';
import { prepareOperatorExecuteBatch, singleActionBatch } from './lib/mcpOpBatch.mjs';

const batch = singleActionBatch('agents.plan_get', { detail: 'compact', limit: 1 }, 1, 't');
assert.equal(batch.context.project_id, 1);
assert.equal(batch.steps[0].params.project_id, 1);
assert.equal(batch.steps[0].params.detail, 'compact');
assert.equal(batch.options.execution_intent, 'direct');
assert.equal(batch.options.operator_trace, 't');
assert.equal(batch.options.goal, undefined);
console.log('✔ mcpOpBatch singleActionBatch shape');

const dup = {
  context: { project_id: 1 },
  options: { execution_intent: 'direct' },
  steps: [
    { id: 's1', action: 'system.ping', params: {} },
    { id: 's2', action: 'system.ping', params: {} },
  ],
};
const prepped = prepareOperatorExecuteBatch(dup, { projectId: 1 });
assert.equal(prepped.batch.steps.length, 2);
assert.deepEqual(prepped.batch.steps.map((step) => step.id), ['s1', 's2']);
console.log('✔ prepareOperatorExecuteBatch preserves distinct logical steps');
