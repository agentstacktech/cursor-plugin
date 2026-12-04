#!/usr/bin/env node
import assert from 'node:assert/strict';
import { singleActionBatch } from './lib/mcpOpBatch.mjs';

const batch = singleActionBatch('agents.plan_get', { detail: 'compact', limit: 1 }, 1, 't');
assert.equal(batch.context.project_id, 1);
assert.equal(batch.steps[0].params.project_id, 1);
assert.equal(batch.steps[0].params.detail, 'compact');
console.log('✔ mcpOpBatch singleActionBatch shape');