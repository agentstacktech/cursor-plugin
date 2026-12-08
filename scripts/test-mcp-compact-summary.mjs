import assert from 'node:assert/strict';
import test from 'node:test';
import { compactExecuteSummary } from './lib/mcpCompactSummary.mjs';

test('compactExecuteSummary shrinks work_next step', () => {
  const raw = {
    ok: true,
    steps: [
      {
        id: 'wg',
        action: 'agents.work_next',
        status: 'success',
        result: {
          data: {
            state: 'waiting',
            fleet_skipped: true,
            packet: { next_action: { action: 'agents.plan_get' } },
            huge_blob: 'x'.repeat(5000),
          },
        },
      },
    ],
  };
  const c = compactExecuteSummary(raw, { full: false });
  assert.equal(c.ok, true);
  assert.equal(c.steps[0].summary.state, 'waiting');
  assert.equal(c.steps[0].summary.fleet_skipped, true);
  assert.equal(c.steps[0].summary.next_action, 'agents.plan_get');
  assert.equal(JSON.stringify(c).length < JSON.stringify(raw).length, true);
});

test('full mode returns raw envelope', () => {
  const raw = { ok: true, steps: [] };
  assert.deepEqual(compactExecuteSummary(raw, { full: true }), raw);
});

test('client_timeout step includes retry_hint', () => {
  const c = compactExecuteSummary(
    {
      ok: false,
      partial_success: true,
      steps: [
        {
          id: 'wg',
          action: 'agents.work_next',
          status: 'error',
          error_code: 'client_timeout',
          error_message: 'HTTP fetch aborted',
        },
      ],
    },
    { full: false },
  );
  assert.match(c.steps[0].retry_hint, /mcp:exec/);
  assert.match(c.steps[0].retry_hint, /agents\.work_next/);
});

test('collapsed single-step execute (no steps array)', () => {
  const raw = {
    ok: true,
    data: {
      detail: 'compact',
      state: 'waiting',
      profile: { user_id: 1, auth_surface: { session_ready: true } },
    },
  };
  const c = compactExecuteSummary(raw, { full: false });
  assert.equal(c.ok, true);
  assert.equal(c.collapsed, true);
  assert.equal(c.summary.session_ready, true);
});

test('collapsed plan_patch is not mistaken for work_next', () => {
  const raw = {
    ok: true,
    data: {
      revision: 1677,
      applied: true,
      ops_applied: 5,
      content_hash: 'abc',
      changed: [{ id: 'rpt-x', status: 'completed' }],
    },
  };
  const c = compactExecuteSummary(raw, { full: false });
  assert.equal(c.collapsed, true);
  assert.equal(c.summary.kind, 'agents.plan_patch');
  assert.equal(c.summary.revision, 1677);
  assert.equal(c.summary.applied, true);
  assert.equal(c.summary.state, undefined);
});

test('collapsed mcp_error server_busy surfaces retry_hint', () => {
  const c = compactExecuteSummary(
    {
      ok: false,
      error: { code: 'mcp_error', message: 'server_busy', retryable: false },
      _operator_step_action: 'agents.plan_patch',
    },
    { full: false },
  );
  assert.equal(c.collapsed, true);
  assert.match(c.retry_hint, /system\.ping/);
});