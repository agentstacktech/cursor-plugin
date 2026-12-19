#!/usr/bin/env node
import assert from 'node:assert/strict';
import {
  extractAsyncJobId,
  jobStatusFromEnvelope,
} from './lib/mcpJobWait.mjs';

const jobStatusEnvelope = {
  ok: true,
  status: 'success',
  data: {
    job_id: 'mcp-1-1-replay',
    status: 'completed',
    steps: [
      {
        id: 's1',
        action: 'system.ping',
        status: 'success',
        result: { ok: true, data: { pong: true, status: 'ok' } },
      },
    ],
  },
};

const row = jobStatusFromEnvelope(jobStatusEnvelope);
assert.equal(row.job_id, 'mcp-1-1-replay');
assert.equal(row.status, 'completed');
assert.equal(extractAsyncJobId(jobStatusEnvelope), 'mcp-1-1-replay');

const queued = jobStatusFromEnvelope({
  ok: true,
  data: {
    execution_mode: 'async',
    job_id: 'mcp-1-1-queued',
    status: 'queued',
  },
});
assert.equal(queued.status, 'queued');
assert.equal(extractAsyncJobId({ data: queued }), 'mcp-1-1-queued');

console.log('test-mcp-job-wait: ok');
