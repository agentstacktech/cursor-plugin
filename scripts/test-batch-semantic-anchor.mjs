import assert from 'node:assert/strict';
import {
  AUDIT_BATCH_ACTIONS,
  batchNeedsSemanticAnchor,
  ensureBatchSemanticAnchor,
  ensureDirectExecutionIntent,
} from '../plugins/agentstack/lib/plugin-kernel/batchSemanticAnchor.mjs';
import { verifyCanonicalCases } from '../plugins/agentstack/lib/plugin-kernel/batchParamAnchorEval.mjs';

assert.equal(batchNeedsSemanticAnchor([{ action: 'system.ping' }], {}), false);
assert.equal(batchNeedsSemanticAnchor([{ action: 'projects.create' }], {}), true);
assert.equal(
  batchNeedsSemanticAnchor([{ action: 'projects.create_project' }], { execution_intent: 'direct' }),
  false,
);
assert.equal(
  batchNeedsSemanticAnchor([{ action: 'script.put', params: { validate_only: true } }], {}),
  false,
);
assert.equal(
  batchNeedsSemanticAnchor([{ action: 'agents.work_next', params: { claim: true } }], {}),
  true,
);
const out = ensureBatchSemanticAnchor(
  { steps: [{ action: 'projects.create_project', params: {} }] },
  'QA goal',
);
assert.equal(out.options.goal, 'QA goal');
const direct = ensureDirectExecutionIntent({
  steps: [
    {
      action: 'script.put',
      params: { script_id: 'x', files: [], validate_only: false },
    },
  ],
});
assert.equal(direct.options.execution_intent, 'direct');
assert.equal(
  batchNeedsSemanticAnchor(
    [
      {
        action: 'diagnostics.reports.ingest_orphans',
        params: { dry_run: false, limit: 5 },
      },
    ],
    {},
  ),
  true,
  'ingest_orphans apply must need anchor even on audit whitelist',
);
const ingestDirect = ensureDirectExecutionIntent({
  steps: [
    {
      action: 'diagnostics.reports.ingest_orphans',
      params: { project_id: 1, dry_run: false, limit: 5 },
    },
  ],
});
assert.equal(ingestDirect.options.execution_intent, 'direct');

for (const row of verifyCanonicalCases(AUDIT_BATCH_ACTIONS)) {
  assert.equal(row.ok, true, `canonical case ${row.id}`);
}

console.log('test-batch-semantic-anchor: ok');
