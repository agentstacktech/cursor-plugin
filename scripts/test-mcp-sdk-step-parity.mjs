import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRevisionFromExecute } from './lib/mcpOpStepData.mjs';

const fixture = JSON.parse(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'mcp-step-golden.json'),
    'utf8',
  ),
);

test('planRevisionFromExecute matches golden revision', () => {
  assert.equal(planRevisionFromExecute(fixture.revision_envelope), 42);
});