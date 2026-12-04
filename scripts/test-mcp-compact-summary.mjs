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