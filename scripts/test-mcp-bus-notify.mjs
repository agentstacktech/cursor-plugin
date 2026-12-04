import assert from 'node:assert/strict';
import {
  buildNotifyStep,
  normalizeNotifyChannel,
} from './lib/mcpBusNotify.mjs';

const tg = buildNotifyStep('telegram', 1, 'hello', {
  idempotency_key: 'deploy-test-key-01',
});
assert.equal(tg.action, 'bots.bus.send');
assert.ok(tg.params.conversation_id.includes('telegram_user'));
assert.equal(tg.params.idempotency_key, 'deploy-test-key-01');

const ops = buildNotifyStep('cursor-ops', 1, 'wave');
assert.equal(ops.action, 'bots.bus.reply');
assert.equal(ops.params.reply_target, 'cursor-ops');

assert.throws(() => normalizeNotifyChannel('unknown'));

console.log('test-mcp-bus-notify: ok');