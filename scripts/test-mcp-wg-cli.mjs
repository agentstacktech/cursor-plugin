#!/usr/bin/env node
import assert from 'node:assert/strict';
import { wgLoopSteps } from './lib/mcpWgPresets.mjs';
import {
  nodeStatusFromPlanGetData,
  planRevisionFromData,
  planRevisionFromExecute,
} from './lib/mcpOpStepData.mjs';
import { agentsListItemsFromExecute } from './lib/mcpWgRun.mjs';
import {
  compactPlanGetParams,
  compactWorkNextParams,
  workNextParamsFromOperatorTail,
  workNextWithEligibilityParams,
  workNextWithOrphanExpandParams,
  wgClaimBatch,
  wgPlanPatchBatch,
  wgCleanupApplyBatch,
} from './lib/mcpWgPresets.mjs';
import {
  buildArchiveOpsForChildIds,
  buildOperatorCompleteOps,
  buildOperatorGatesOnlyOps,
  buildReportAbsentWgCloseOps,
  isReportPlanWgNodeId,
  parseNodeIdsParam,
  peelPlanPatchFlags,
} from './lib/mcpWorkGraphCli.mjs';
import {
  reconcileWgCandidateNodeIds,
  reportPlaneDodBatch,
} from './lib/mcpDiagnosticsCli.mjs';
import {
  planClaimReceiptOk,
  reconcileClaimReceiptPersist,
} from './lib/mcpClaimPersistGate.mjs';

assert.equal(wgLoopSteps(1).length, 2);
const claimBatch = wgClaimBatch(1, { node_ids: ['n1'], agent_id: 'a1' });
assert.equal(claimBatch.steps.length, 2);
assert.equal(claimBatch.steps[0].action, 'agents.plan_get');
assert.equal(claimBatch.steps[1].action, 'agents.plan_claim');
assert.equal(claimBatch.steps[1].params.if_match_revision, undefined);
const claimHydrate = wgClaimBatch(1, { node_ids: ['n1'], agent_id: 'a1' }, { hydrateEligibility: true });
assert.equal(claimHydrate.steps.length, 3);
assert.equal(claimHydrate.steps[1].action, 'agents.work_next');
const patchBatch = wgPlanPatchBatch(1, { ops: [{ op: 'noop' }] });
assert.equal(patchBatch.steps[1].action, 'agents.plan_patch');
assert.equal(patchBatch.steps[1].params.if_match_revision, undefined);
const cleanupDry = wgCleanupApplyBatch(1, { dry_run: true });
assert.equal(cleanupDry.steps.length, 1);
const cleanupApply = wgCleanupApplyBatch(1, { dry_run: false });
assert.equal(cleanupApply.steps.length, 2);
assert.equal(cleanupApply.steps[1].action, 'agents.plan_cleanup_apply');
assert.equal(wgLoopSteps(1)[0].action, 'agents.plan_get');
assert.equal(wgLoopSteps(1)[1].action, 'agents.work_next');
assert.deepEqual(wgLoopSteps(1)[1].dependsOn, ['plan']);
assert.equal(
  agentsListItemsFromExecute({
    ok: true,
    data: { items: [{ uuid: 'orch-1', title: 'Project Orchestrator', status: 'live' }] },
  })[0].uuid,
  'orch-1',
);
assert.equal(compactWorkNextParams(1).rank_only, true);
assert.equal(workNextParamsFromOperatorTail(1).rank_only, true);
assert.equal(
  workNextParamsFromOperatorTail(1, { detail: 'full' }).detail,
  'full',
);
assert.equal(
  workNextParamsFromOperatorTail(1, { include_execution_eligibility: true })
    .include_execution_eligibility,
  true,
);
const fullViaPreset = workNextWithEligibilityParams(1, {
  detail: 'full',
  include_execution_eligibility: true,
});
assert.equal(fullViaPreset.rank_only, undefined);
assert.equal(fullViaPreset.detail, 'full');
assert.equal(fullViaPreset.include_execution_eligibility, true);

assert.deepEqual(buildArchiveOpsForChildIds(['a', 'b']), [
  { op: 'archive', id: 'a' },
  { op: 'archive', id: 'b' },
]);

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

const verifyingOps = buildOperatorCompleteOps('n1', 'ev', { fromStatus: 'verifying' });
assert.ok(!verifyingOps.some((o) => o.status === 'in_progress'));
assert.equal(verifyingOps.at(-1).status, 'completed');

const externalOps = buildOperatorCompleteOps('pl-prod-verify', 'deploy ok', {
  fromStatus: 'waiting_external',
});
assert.equal(externalOps[0].status, 'ready');
assert.equal(externalOps.at(-1).status, 'completed');

assert.equal(
  nodeStatusFromPlanGetData({ nodes: { n1: { status: 'in_progress' } } }, 'n1'),
  'in_progress',
);
assert.equal(
  nodeStatusFromPlanGetData({ cards: [{ id: 'rpt-x', status: 'verifying' }] }, 'rpt-x'),
  'verifying',
);
assert.equal(
  nodeStatusFromPlanGetData(
    { task_list: { tasks: [{ id: 'rpt-rpt_abc', status: 'completed' }] } },
    'rpt-rpt_abc',
  ),
  'completed',
);

const dod = reportPlaneDodBatch(1);
assert.equal(dod.steps.length, 4);
assert.equal(dod.steps[0].action, 'diagnostics.reports.backlog_summary');
assert.equal(dod.steps[2].params.target, 'resolved_wg_leaves');
assert.equal(dod.steps[3].action, 'diagnostics.reports.ingest_orphans');
assert.equal(dod.steps[3].params.manifest_only, true);

assert.equal(isReportPlanWgNodeId('rpt-rpt_abc'), true);
assert.equal(isReportPlanWgNodeId('wk-foo'), false);
const waived = buildReportAbsentWgCloseOps('rpt-rpt_x', 'ev', { fromStatus: 'pending' });
assert.equal(waived.length, 5);
assert.equal(waived.some((o) => o.key === 'completion_waived'), true);
assert.deepEqual(
  reconcileWgCandidateNodeIds({ candidates: [{ node_id: 'rpt-rpt_a' }], count: 1 }),
  ['rpt-rpt_a'],
);

const dishonest = reconcileClaimReceiptPersist({
  claimed: ['n1'],
  ok: true,
  previous_revision: 4596,
  new_revision: 4596,
  task_list: { ecosystem_slice_busy: true, retry_after_ms: 2000 },
});
assert.equal(dishonest.claimed?.length, 0);
assert.equal(dishonest.error_code, 'ecosystem_slice_busy');
assert.equal(
  planClaimReceiptOk({
    claimed: ['n1'],
    ok: true,
    previous_revision: 1,
    new_revision: 2,
  }),
  true,
);
assert.equal(
  planClaimReceiptOk({
    claimed: ['n1'],
    ok: true,
    previous_revision: 4596,
    new_revision: 4596,
    task_list: { ecosystem_slice_busy: true },
  }),
  false,
);

console.log('✔ work graph CLI presets + revision parse');