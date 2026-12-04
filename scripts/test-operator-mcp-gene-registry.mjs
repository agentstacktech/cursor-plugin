/**
 * Registry SoT: operator_mcp_gene_registry.py --audit
 * @gene repo.plugins.operator_mcp_cli.gen1
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const py = process.env.PYTHON || 'python';

function runJson(args) {
  const out = execFileSync(py, args, { cwd: repoRoot, encoding: 'utf8' });
  return JSON.parse(out);
}

test('operator mcp gene registry audit passes', () => {
  const payload = runJson([
    'agentstack-core/scripts/tooling/operator_mcp_gene_registry.py',
    '--audit',
  ]);
  assert.equal(payload.ok, true, payload.blockers?.join('; '));
  assert.ok(payload.route_count >= 10);
});

test('resolve ranks safe cycle preset', () => {
  const payload = runJson([
    'agentstack-core/scripts/tooling/operator_mcp_gene_registry.py',
    'resolve',
    'tenant safe cycle promote',
  ]);
  assert.equal(payload.ok, true);
  assert.equal(payload.hits[0].id, 'tenant_safe_cycle');
  assert.ok(payload.hits[0].genes.includes('repo.ops.ecosystem_safe_cycle.gen1'));
});