#!/usr/bin/env node
/** Intake tail wg params stay in sync with wg-loop SoT; plan uses revision-only slice. */
import assert from 'node:assert/strict';
import {
  platformIntakeTailBatch,
  platformIntakeWhoamiTailBatch,
} from './lib/mcpOpPresets.mjs';
import {
  compactWorkNextParams,
  revisionOnlyPlanGetParams,
  wgLoopSteps,
} from './lib/mcpWgPresets.mjs';

const tail = platformIntakeTailBatch(1).steps;
const loop = wgLoopSteps(1);
const tailPlan = tail.find((s) => s.id === 'plan');
const tailWg = tail.find((s) => s.id === 'wg');
const loopWg = loop.find((s) => s.id === 'wg');

assert.deepEqual(tailPlan?.params, revisionOnlyPlanGetParams(1));
assert.deepEqual(tailWg?.params, loopWg?.params);
assert.deepEqual(tailWg?.params, compactWorkNextParams(1));
const whoamiTail = platformIntakeWhoamiTailBatch(1).steps;
assert.equal(whoamiTail.length, 4);
assert.equal(whoamiTail[0].id, 'whoami');
assert.deepEqual(whoamiTail.slice(1).map((s) => s.id), ['plan', 'reports', 'wg']);

console.log('✔ intake tail plan/wg params (revision-only plan + wg-loop work_next)');
console.log('✔ skip-inbox whoami+tail batch is whoami + platformIntakeTailBatch');