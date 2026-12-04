import assert from 'node:assert/strict';
import test from 'node:test';

import { batchCompleted } from './lib/mcpIntakeContract.mjs';

function responseFor(payload) {
  return {
    steps: [
      {
        id: 'inbox',
        action: 'bots.bus.inbox_operator_intake',
        status: 'success',
        result: { data: payload },
      },
    ],
  };
}

test('accepts complete intake only with an authoritative aggregate count', () => {
  assert.equal(
    batchCompleted(
      responseFor({ poll_status: 'complete', unacked_inbound_count_complete: true }),
    ),
    true,
  );
  assert.equal(
    batchCompleted(
      responseFor({ poll_status: 'complete', unacked_inbound_count_complete: false }),
    ),
    false,
  );
});

test('legacy intake requires every mailbox count to be complete', () => {
  assert.equal(
    batchCompleted(
      responseFor({
        by_handle: [
          { ok: true, unacked_count_complete: true },
          { ok: true, unacked_count_complete: true },
        ],
      }),
    ),
    true,
  );
  assert.equal(
    batchCompleted(responseFor({ by_handle: [{ ok: true }] })),
    false,
  );
});

test('rejects partial or structurally incomplete batches', () => {
  assert.equal(
    batchCompleted({
      ...responseFor({ poll_status: 'partial', unacked_inbound_count_complete: false }),
      partial_success: true,
    }),
    false,
  );
  assert.equal(batchCompleted({ steps: [{ id: 'whoami', status: 'success' }] }), false);
});
