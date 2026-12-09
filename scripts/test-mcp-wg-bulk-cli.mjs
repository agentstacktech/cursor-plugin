import assert from 'node:assert/strict';
import { buildBulkSetStatusOps } from './lib/mcpWgBulkCli.mjs';

const ops = buildBulkSetStatusOps(['n1', 'n2'], 'pending', {
  gateEvidence: 'wave-note',
});
assert.equal(ops.length, 4);
assert.equal(ops[0].op, 'set');
assert.equal(ops[1].key, 'gate_evidence');
console.log('test-mcp-wg-bulk-cli: OK');