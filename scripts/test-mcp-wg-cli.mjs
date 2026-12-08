#!/usr/bin/env node
import assert from 'node:assert/strict';
import { wgLoopSteps } from './lib/mcpWgPresets.mjs';
import { planRevisionFromData, planRevisionFromExecute } from './lib/mcpOpStepData.mjs';
import {
  compactPlanGetParams,
  compactWorkNextParams,
  workNextWithOrphanExpandParams,
} from './lib/mcpWgPresets.mjs';
import {
  buildOperatorCompleteOps,
  buildOperatorGatesOnlyOps,
  parseNodeIdsParam,
  peelPlanPatchFlags,
} from './lib/mcpWorkGraphCli.mjs';

assert.equal(wgLoopSteps(1).length, 2);
assert.equal(wgLoopSteps(1)[0].action, 'agents.plan_get');
assert.equal(wgLoopSteps(1)[1].action, 'agents.work_next');

assert.deepEqual(parseNodeIdsParam({ node_ids: 'a,b' }), ['a', 'b']);
assert.deepEqual(parseNodeIdsParam({ node_ids: 'solo' }), ['solo']);

const peeled = peelPlanPatchFlags(['if_match_revision=3', '--ops-file', 'x.json']);
assert.equal(peeled.opsFile, 'x.json');

assert.equal(planRevisionFromData({ revision: 42 }), 42);
assert.equal(planRevisionFromData({ summary: { revision: 7 } }), 7);

const rev = planRevisionFromExecute({
  ok: true,
  steps: [
    {
      action: 'agents.plan_get',
      status: 'success',
      result: { data: { revision: 42, summary: {} } },
    },
  ],
});
assert.equal(rev, 42);

assert.deepEqual(compactPlanGetParams(1).detail, 'compact');
assert.equal(compactWorkNextParams(1).include_execution_eligibility, undefined);
assert.equal(compactWorkNextParams(1).expand, undefined);
assert.ok(workNextWithOrphanExpandParams(1).expand?.includes('orphan_backlog_top3'));

const closureOps = buildOperatorCompleteOps('n1', 'evidence');
assert.equal(closureOps[0].op, 'set');
assert.equal(closureOps[0].status, 'in_progress');
assert.equal(closureOps.at(-1).status, 'completed');
assert.ok(closureOps.some((o) => o.op === 'set_meta' && o.key === 'gates_passed'));

const gatesOnly = buildOperatorGatesOnlyOps('n1', 'evidence');
assert.equal(gatesOnly.length, 2);
assert.ok(gatesOnly.every((o) => o.op === 'set_meta'));
assert.ok(!gatesOnly.some((o) => o.status));

console.log('✔ work graph CLI presets + revision parse');