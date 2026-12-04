import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  safeCycleSteps,
  tenantCycleParamsFromTail,
} from './lib/mcpSafeCyclePresets.mjs';

test('tenantCycleParamsFromTail requires env_uuid', () => {
  assert.throws(
    () => tenantCycleParamsFromTail(1444, []),
    /env_uuid required/,
  );
  const p = tenantCycleParamsFromTail(1444, ['env_uuid=abc-123']);
  assert.equal(p.env_uuid, 'abc-123');
});

test('safeCycleSteps are separate actions (not one batch contract)', () => {
  const steps = safeCycleSteps(1444, { env_uuid: 'x' }, 'promote');
  assert.equal(steps.length, 3);
  assert.deepEqual(
    steps.map((s) => s.action),
    ['generation.diff_vs_prod', 'generation.gates', 'generation.promote'],
  );
});