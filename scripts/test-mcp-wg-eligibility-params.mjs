#!/usr/bin/env node
import assert from 'node:assert/strict';
import {
  claimLadderNeedsFullPoll,
  compactWorkNextParams,
  workNextWithEligibilityParams,
} from './lib/mcpWgPresets.mjs';

const compact = compactWorkNextParams(1);
assert.equal(compact.rank_only, true);
assert.equal(compact.detail, 'compact');

const full = workNextWithEligibilityParams(1);
assert.equal(full.detail, 'full');
assert.equal(full.include_execution_eligibility, true);
assert.equal(full.rank_only, undefined);
assert.equal(full.claim, false);

assert.equal(
  claimLadderNeedsFullPoll({
    diagnostics: { eligibility_evaluated: true },
    next_action: 'plan_claim',
  }),
  false,
);
assert.equal(claimLadderNeedsFullPoll({ diagnostics: {} }), true);

console.log('✔ workNextWithEligibilityParams is full hydrate (no rank_only)');