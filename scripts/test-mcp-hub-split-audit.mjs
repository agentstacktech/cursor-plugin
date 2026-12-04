import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const fixture = join(root, 'shared', 'fixtures', 'mcp_ecosystem_hub_actions.v1.json');
const execute = join(dirname(fileURLToPath(import.meta.url)), 'mcp-execute.mjs');

test('mcp-execute loads hub actions from shared fixture', () => {
  const expected = new Set(JSON.parse(readFileSync(fixture, 'utf8')).actions || []);
  assert.ok(expected.size > 3, 'fixture actions');
  const src = readFileSync(execute, 'utf8');
  assert.match(src, /mcp_ecosystem_hub_actions\.v1\.json/);
});