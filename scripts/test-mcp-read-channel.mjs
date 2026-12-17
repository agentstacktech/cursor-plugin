/**
 * Regression: agentstack.read accepts read/evaluate packs (operator bridge).
 * Run: node provided_plugins/cursor-plugin/scripts/test-mcp-read-channel.mjs
 */
import assert from 'node:assert/strict';
import { executeReadBatch } from './lib/mcpOperatorSession.mjs';

async function main() {
  const body = {
    context: { project_id: 1 },
    steps: [{ id: 'ping', action: 'system.ping', params: {} }],
    options: { continueOnError: true },
  };
  const res = await executeReadBatch(body, { timeoutMs: 60_000 });
  assert.ok(res && res.ok !== false, `read channel failed: ${JSON.stringify(res).slice(0, 400)}`);
  const steps =
    res.result?.steps ?? res.json?.result?.steps ?? res.steps ?? res.data?.steps;
  const compactSingle =
    res.envelope === 'compact' &&
    (res.succeeded_count >= 1 || res.summary?.succeeded >= 1) &&
    res.data?.pong === true;
  assert.ok(
    (Array.isArray(steps) && steps.length > 0) || compactSingle,
    'expected steps or compact read success (system.ping data.pong)',
  );
  console.log('OK mcp-read-channel system.ping');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});