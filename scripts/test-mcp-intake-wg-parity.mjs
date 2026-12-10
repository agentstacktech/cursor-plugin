#!/usr/bin/env node
/** Intake tail wg params stay in sync with wg-loop SoT; plan uses revision-only slice. */
import assert from 'node:assert/strict';
import { platformIntakeTailBatch } from './lib/mcpOpPresets.mjs';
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
console.log('✔ intake tail plan/wg params (revision-only plan + wg-loop work_next)');