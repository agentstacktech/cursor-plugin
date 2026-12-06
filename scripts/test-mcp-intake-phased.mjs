import assert from 'node:assert/strict';
import test from 'node:test';

import {
  intakeCollectionOk,
  intakeMaxHttpAttempts,
  intakeTailStepTimeoutMs,
  intakeTotalTimeoutMs,
  mergeExecuteViews,
  removeStaleIntakeLockIfNeeded,
  responseSteps,
  synthesizeStepsFromWireEnvelope,
} from './lib/mcpIntakePhased.mjs';
import { batchTimeoutMs } from './lib/mcpOpTimeout.mjs';

test('intake total deadline default is 3 minutes not 7', () => {
  const prev = process.env.AGENTSTACK_MCP_INTAKE_TOTAL_TIMEOUT_MS;
  delete process.env.AGENTSTACK_MCP_INTAKE_TOTAL_TIMEOUT_MS;
  assert.equal(intakeTotalTimeoutMs(), 180_000);
  if (prev !== undefined) process.env.AGENTSTACK_MCP_INTAKE_TOTAL_TIMEOUT_MS = prev;
});

test('intake total deadline and HTTP attempts are bounded', () => {
  assert.ok(intakeTotalTimeoutMs() >= 120_000);
  assert.ok(intakeTotalTimeoutMs() <= 900_000);
  assert.ok(intakeMaxHttpAttempts() >= 1 && intakeMaxHttpAttempts() <= 4);
});

test('tail step timeouts are bounded per step', () => {
  assert.equal(intakeTailStepTimeoutMs('plan'), 30_000);
  assert.equal(intakeTailStepTimeoutMs('reports'), 45_000);
  assert.equal(intakeTailStepTimeoutMs('wg'), 120_000);
});

test('batchTimeoutMs uses heaviest step in batch', () => {
  const ms = batchTimeoutMs({
    steps: [
      { action: 'auth.get_profile' },
      { action: 'agents.work_next' },
    ],
  });
  assert.ok(ms >= 120_000);
});

test('batchTimeoutMs treats bots.bus.ack like inbox poll budget', () => {
  const ms = batchTimeoutMs({ steps: [{ action: 'bots.bus.ack' }] });
  assert.ok(ms >= 90_000);
});

test('stale intake lock helper is exported', () => {
  assert.equal(typeof removeStaleIntakeLockIfNeeded, 'function');
});

test('synthesizeStepsFromWireEnvelope maps compact whoami to intake step', () => {
  const steps = synthesizeStepsFromWireEnvelope({
    ok: true,
    _operator_step_id: 'whoami',
    completion: { completed: ['bots.bus.whoami'] },
    data: { credential_kind: 'api_key' },
  });
  assert.equal(steps?.length, 1);
  assert.equal(steps[0].id, 'whoami');
  assert.equal(steps[0].status, 'success');
});

test('intakeCollectionOk passes skip-inbox tail when wire v2 steps synthesized', () => {
  const tail = mergeExecuteViews([
    {
      ok: true,
      _operator_step_id: 'plan',
      completion: { completed: ['agents.plan_get'] },
      data: { revision: 1 },
    },
    {
      ok: true,
      _operator_step_id: 'reports',
      completion: { completed: ['diagnostics.reports.backlog_summary'] },
      data: { orphan_count: 0 },
    },
    {
      ok: true,
      _operator_step_id: 'wg',
      completion: { completed: ['agents.work_next'] },
      data: { state: 'actionable' },
    },
  ]);
  const merged = mergeExecuteViews([
    {
      ok: true,
      _operator_step_id: 'whoami',
      completion: { completed: ['bots.bus.whoami'] },
      data: {},
    },
    tail,
  ]);
  assert.equal(responseSteps(merged).length, 4);
  assert.equal(
    intakeCollectionOk(merged, { fallback: null, skipInbox: true }),
    true,
  );
});

test('mergeExecuteViews marks partial when any step errors', () => {
  const merged = mergeExecuteViews([
    { ok: true, steps: [{ id: 'plan', status: 'success' }] },
    {
      ok: false,
      steps: [{ id: 'wg', status: 'error', error_code: 'client_timeout' }],
    },
  ]);
  assert.equal(merged.ok, false);
  assert.equal(merged.partial_success, true);
  assert.equal(merged.steps.length, 2);
});