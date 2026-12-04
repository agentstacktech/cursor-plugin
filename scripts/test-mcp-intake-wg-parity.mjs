#!/usr/bin/env node
/** Intake tail plan/wg params stay in sync with wg-loop SoT. */
import assert from 'node:assert/strict';
import { platformIntakeTailBatch } from './lib/mcpOpPresets.mjs';
import { wgLoopSteps } from './lib/mcpWgPresets.mjs';

const tail = platformIntakeTailBatch(1).steps;
const loop = wgLoopSteps(1);
const tailPlan = tail.find((s) => s.id === 'plan');
const tailWg = tail.find((s) => s.id === 'wg');
assert.deepEqual(tailPlan?.params, loop[0].params);
assert.deepEqual(tailWg?.params, loop[1].params);
console.log('✔ intake tail matches wg-loop plan/work_next params');