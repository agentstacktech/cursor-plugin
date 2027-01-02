#!/usr/bin/env node
import assert from 'node:assert/strict';
import {
  isEcosystemSliceBusyEnvelope,
  isIngestOrphansPlanConflictEnvelope,
  isPostgresMutationPausedEnvelope,
} from './lib/mcpExecuteStepRetry.mjs';
import {
  claimPatchPersistGate,
  planClaimTerminalNoSliceRetry,
  reconcileClaimReceiptPersist,
} from './lib/mcpClaimPersistGate.mjs';

assert.equal(
  claimPatchPersistGate({ ecosystem_slice_busy: true, retry_after_ms: 1500 }, 10, 10)?.error_code,
  'ecosystem_slice_busy',
);
assert.equal(claimPatchPersistGate({ new_revision: 11 }, 10, 11), null);

const cleaned = reconcileClaimReceiptPersist({
  claimed: ['pl-070841'],
  claim_count: 1,
  ok: true,
  previous_revision: 4596,
  new_revision: 4596,
  task_list: { ecosystem_slice_busy: true, persist_ms: 8000 },
});
assert.deepEqual(cleaned.claimed, []);
assert.equal(cleaned.ok, false);

assert.equal(
  isEcosystemSliceBusyEnvelope({
    ok: true,
    steps: [
      {
        action: 'agents.plan_claim',
        result: { data: { claimed: ['x'], task_list: { ecosystem_slice_busy: true } } },
      },
    ],
  }),
  true,
);

assert.equal(
  isPostgresMutationPausedEnvelope({
    ok: false,
    error_code: 'db_unavailable',
    error: 'Postgres recovery — batch mutation paused',
    retryable: false,
  }),
  true,
);
assert.equal(
  isPostgresMutationPausedEnvelope({
    ok: false,
    error_code: 'db_unavailable',
    retryable: true,
    retry_after_ms: 2000,
  }),
  false,
);

assert.equal(
  planClaimTerminalNoSliceRetry(
    {
      ok: false,
      steps: [
        {
          action: 'agents.plan_claim',
          result: {
            data: {
              claimed: [],
              task_list: { plan_patch_skipped: true, new_revision: 5060 },
              previous_revision: 5060,
            },
          },
        },
      ],
    },
    null,
  ),
  true,
);
assert.equal(
  planClaimTerminalNoSliceRetry(
    {
      ok: false,
      steps: [{ action: 'agents.plan_claim', error_code: 'node_not_found' }],
    },
    null,
  ),
  true,
);

assert.equal(
  isIngestOrphansPlanConflictEnvelope(
    {
      ok: false,
      error_code: 'plan_archive_conflict',
      retryable: false,
    },
    {
      steps: [
        {
          action: 'diagnostics.reports.ingest_orphans',
          params: { project_id: 1, dry_run: false },
        },
      ],
    },
  ),
  true,
);

console.log('✔ mcp claim persist gate + slice busy detection');