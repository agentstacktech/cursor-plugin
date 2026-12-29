import assert from 'node:assert/strict';
import test from 'node:test';
import {
  executeRawFailedWithPlanRevisionConflict,
  extractPlanPatchRevisionAfter,
  runPlanPatchBatchWithCasRetry,
} from './mcpWgCasRetry.mjs';

test('extractPlanPatchRevisionAfter reads revision_after', () => {
  assert.equal(
    extractPlanPatchRevisionAfter({
      steps: [{ id: 'patch', summary: { revision_after: 4512, persisted: false } }],
    }),
    4512,
  );
});

test('executeRawFailedWithPlanRevisionConflict detects code', () => {
  assert.equal(
    executeRawFailedWithPlanRevisionConflict({ error_code: 'plan_revision_conflict' }),
    true,
  );
  assert.equal(executeRawFailedWithPlanRevisionConflict({ ok: true }), false);
});

test('runPlanPatchBatchWithCasRetry retries on conflict', async () => {
  let calls = 0;
  const buildBatch = async () => ({ steps: [{ id: 'patch' }] });
  const runSingleBatch = async () => {
    calls += 1;
    if (calls === 1) {
      return { compact: { ok: false }, raw: { error_code: 'plan_revision_conflict' } };
    }
    return { compact: { ok: true }, raw: { ok: true } };
  };
  const result = await runPlanPatchBatchWithCasRetry(buildBatch, runSingleBatch, {
    maxAttempts: 3,
    retryDelayMs: 1,
  });
  assert.equal(result.compact.ok, true);
  assert.equal(calls, 2);
});