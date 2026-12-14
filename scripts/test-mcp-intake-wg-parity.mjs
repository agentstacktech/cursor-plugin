#!/usr/bin/env node
/** Intake tail wg params stay in sync with wg-loop SoT; plan uses revision-only slice. */
import assert from 'node:assert/strict';
import {
  intakeBacklogSummaryParams,
  intakeWorkNextParams,
  platformIntakeTailBatch,
  platformIntakeWhoamiInboxTailBatch,
  platformIntakeWhoamiTailBatch,
} from './lib/mcpOpPresets.mjs';
import { revisionOnlyPlanGetParams } from './lib/mcpWgPresets.mjs';

const tail = platformIntakeTailBatch(1).steps;
const tailPlan = tail.find((s) => s.id === 'plan');
const tailReports = tail.find((s) => s.id === 'reports');
const tailWg = tail.find((s) => s.id === 'wg');
assert.deepEqual(tailPlan?.params, revisionOnlyPlanGetParams(1));
assert.deepEqual(tailReports?.params, intakeBacklogSummaryParams(1));
assert.equal(tailReports?.params.manifest_only, false);
assert.equal(tailReports?.params.limit, 200);
assert.deepEqual(tailWg?.params, intakeWorkNextParams(1));
const whoamiTail = platformIntakeWhoamiTailBatch(1).steps;
assert.equal(whoamiTail.length, 4);
assert.equal(whoamiTail[0].id, 'whoami');
assert.deepEqual(whoamiTail.slice(1).map((s) => s.id), ['plan', 'reports', 'wg']);

const whoamiInboxTail = platformIntakeWhoamiInboxTailBatch(1).steps;
assert.equal(whoamiInboxTail.length, 5);
assert.deepEqual(
  whoamiInboxTail.map((s) => s.id),
  ['whoami', 'inbox', 'plan', 'reports', 'wg'],
);

console.log('✔ intake tail plan/wg params (revision-only plan + wg-loop work_next)');
console.log('✔ skip-inbox whoami+tail batch is whoami + platformIntakeTailBatch');
console.log('✔ default whoami+inbox+tail single HTTP batch (5 steps)');