#!/usr/bin/env node
import assert from 'node:assert/strict';
import {
  ackTargetsFromIntakePayload,
  buildAckBatchesFromTargets,
} from './lib/mcpBusAckIntake.mjs';

const payload = {
  steps: [
    {
      id: 'inbox',
      action: 'bots.bus.inbox_operator_intake',
      result: {
        data: {
          ack_targets: [
            {
              conversation_id: 'agentbus:cursor-ops',
              message_id: 'm1',
              handle: 'cursor-deploy',
            },
            {
              conversation_id: 'agentbus:cursor-ops',
              message_id: 'm2',
              handle: 'cursor-deploy',
            },
            {
              conversation_id: 'agentbus:cursor-deploy',
              message_id: 'm3',
              handle: 'cursor-deploy',
            },
          ],
        },
      },
    },
  ],
};

assert.equal(ackTargetsFromIntakePayload(payload).length, 3);

const batches = buildAckBatchesFromTargets(ackTargetsFromIntakePayload(payload));
assert.equal(batches.length, 2);
const opsBatch = batches.find((b) => b.params.conversation_id === 'agentbus:cursor-ops');
assert.deepEqual(opsBatch.params.message_ids, ['m1', 'm2']);
assert.equal(opsBatch.params.handle, 'cursor-deploy');

const single = buildAckBatchesFromTargets([
  {
    conversation_id: 'agentbus:x',
    message_id: 'only',
    handle: 'cursor-ops',
  },
]);
assert.equal(single[0].params.message_id, 'only');
assert.equal(single[0].params.message_ids, undefined);

console.log('✔ mcp bus ack-intake grouping');