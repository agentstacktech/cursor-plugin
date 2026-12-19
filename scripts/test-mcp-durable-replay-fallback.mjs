import assert from 'node:assert/strict';
import test from 'node:test';
import {
  batchEnvelopeHasDurableIdempotencyConflict,
  durableJobIdFromBatch,
  isDurableIdempotencyConflictMessage,
} from './lib/mcpDurableReplayFallback.mjs';

test('isDurableIdempotencyConflictMessage matches scope and work_item codes', () => {
  assert.ok(isDurableIdempotencyConflictMessage('idempotency_scope_conflict'));
  assert.ok(
    isDurableIdempotencyConflictMessage('work_item_idempotency_conflict_without_claim'),
  );
  assert.ok(!isDurableIdempotencyConflictMessage('not_found'));
});

test('batchEnvelopeHasDurableIdempotencyConflict detects failed async step', () => {
  const out = {
    ok: false,
    data: {
      steps: [
        {
          id: 'safe_async_ping',
          ok: false,
          error_code: 'idempotency_scope_conflict',
        },
      ],
    },
  };
  assert.ok(batchEnvelopeHasDurableIdempotencyConflict(out));
});

test('durableJobIdFromBatch is stable for replay poll', () => {
  const batch = {
    context: { project_id: 1 },
    options: { async: true, idempotency_key: 'qa-mcp-async-ping-20261217-project1-v1' },
  };
  assert.equal(
    durableJobIdFromBatch(batch, 1),
    'mcp-1-1-qa-mcp-async-ping-20261217-project1-v1',
  );
});